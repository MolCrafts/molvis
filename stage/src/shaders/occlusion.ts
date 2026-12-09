import { Effect } from "@babylonjs/core";

/**
 * Ambient occlusion and soft shadows from the impostor G-buffer (view-space
 * normal in rgb, view-space z in a; a = 0 where nothing opaque was drawn).
 *
 * One sample of the occlusion is noisy by design: its AO kernel and its
 * light direction are rotated by `uSample`, and averaging samples — over
 * still frames on screen, over supersamples in a capture — converges to
 * smooth occlusion and penumbrae.
 */
const SHARED = `
precision highp float;

uniform mat4 projection;

// Clip → view inverse for a projection whose x/y rows have no cross terms:
// perspective, orthographic, and their tile and jitter offsets.
vec3 viewPosition(vec2 uv, float z) {
    vec2 ndc = uv * 2.0 - 1.0;
    float w = projection[2][3] * z + projection[3][3];
    float x = (ndc.x * w - projection[2][0] * z - projection[3][0]) / projection[0][0];
    float y = (ndc.y * w - projection[2][1] * z - projection[3][1]) / projection[1][1];
    return vec3(x, y, z);
}

vec2 project(vec3 p) {
    vec4 clip = projection * vec4(p, 1.0);
    return clip.xy / clip.w * 0.5 + 0.5;
}

float hash(vec3 p) {
    p = fract(p * vec3(0.1031, 0.1030, 0.0973));
    p += dot(p, p.yxz + 33.33);
    return fract((p.x + p.y) * p.z);
}
`;

const OCCLUSION = `${SHARED}
varying vec2 vUV;
uniform sampler2D gbufferSampler;
uniform float uSample;
uniform float uAoRadius;
uniform float uAoStrength;
uniform float uShadowStrength;
uniform float uShadowLength;
uniform float uLightSpread;
uniform vec3 uLightDir;

const int AO_SAMPLES = 12;
const int SHADOW_STEPS = 24;

// Is the scene surface at p's pixel in front of p by more than bias?
// 0 off-screen, on background, or too far in front (a different layer).
float occluderAt(vec3 p, float bias, float thickness) {
    vec2 uv = project(p);
    if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) return 0.0;
    float z = texture2D(gbufferSampler, uv).a;
    if (z == 0.0) return 0.0;
    float gap = abs(p.z) - abs(z);
    return (gap > bias && gap < thickness) ? 1.0 : 0.0;
}

void main() {
    vec4 g = texture2D(gbufferSampler, vUV);
    if (g.a == 0.0) {
        gl_FragColor = vec4(1.0, 1.0, 0.0, 0.0);
        return;
    }
    vec3 p = viewPosition(vUV, g.a);
    vec3 n = normalize(g.rgb);
    vec3 seed = vec3(gl_FragCoord.xy, uSample);
    vec3 helper = abs(n.z) < 0.9 ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0);
    vec3 t = normalize(cross(helper, n));
    vec3 b = cross(n, t);
    float bias = 0.02 * uAoRadius;

    float ao = 1.0;
    if (uAoStrength > 0.0) {
        float occluded = 0.0;
        float spin = hash(seed) * 6.2831853;
        for (int k = 0; k < AO_SAMPLES; k++) {
            float fk = float(k);
            float u1 = fract(hash(seed + fk * 7.13) + fk / float(AO_SAMPLES));
            float u2 = fract(fk * 0.618034 + spin / 6.2831853);
            float u3 = hash(seed.yxz + fk * 3.71);
            float r = sqrt(u1);
            float phi = 6.2831853 * u2;
            vec3 dir = t * (r * cos(phi)) + b * (r * sin(phi)) + n * sqrt(1.0 - u1);
            float reach = uAoRadius * mix(0.15, 1.0, u3 * u3);
            occluded += occluderAt(p + dir * reach, bias, uAoRadius * 2.0);
        }
        ao = 1.0 - uAoStrength * occluded / float(AO_SAMPLES);
    }

    float shadow = 1.0;
    vec3 L = normalize(uLightDir);
    if (uShadowStrength > 0.0 && dot(n, L) > 0.0) {
        vec3 wobble = vec3(hash(seed + 1.7), hash(seed + 2.9), hash(seed + 4.3)) * 2.0 - 1.0;
        vec3 ray = normalize(L + uLightSpread * wobble);
        float step = uShadowLength / float(SHADOW_STEPS);
        vec3 origin = p + n * bias;
        float start = hash(seed + 5.1);
        for (int k = 0; k < SHADOW_STEPS; k++) {
            vec3 q = origin + ray * (step * (float(k) + start));
            if (occluderAt(q, bias, uAoRadius * 2.0) > 0.0) {
                shadow = 1.0 - uShadowStrength;
                break;
            }
        }
    }
    gl_FragColor = vec4(ao, shadow, abs(g.a), 1.0);
}
`;

/**
 * Running mean of occlusion samples per pixel, restarted where the depth
 * moved (geometry changed under a still camera) or on `uReset`.
 * Out: ao, shadow, depth, samples so far.
 */
const BLEND = `
precision highp float;
varying vec2 vUV;
uniform sampler2D currentSampler;
uniform sampler2D historySampler;
uniform float uReset;
uniform float uMaxSamples;

void main() {
    vec4 current = texture2D(currentSampler, vUV);
    vec4 history = texture2D(historySampler, vUV);
    bool moved = abs(history.b - current.b) > 0.002 * max(current.b, 1.0);
    if (uReset > 0.5 || history.a < 0.5 || moved) {
        gl_FragColor = vec4(current.rg, current.b, 1.0);
        return;
    }
    float n = min(history.a, uMaxSamples);
    gl_FragColor = vec4(mix(history.rg, current.rg, 1.0 / (n + 1.0)), current.b, n + 1.0);
}
`;

/**
 * Darken the sRGB scene color by occlusion and shadow, in linear light.
 * Occlusion alpha > 0 marks a computed pixel.
 */
const COMPOSITE = `
precision highp float;
varying vec2 vUV;
uniform sampler2D textureSampler;
uniform sampler2D occlusionSampler;

vec3 toLinear(vec3 c) {
    return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c));
}
vec3 toSrgb(vec3 c) {
    return mix(c * 12.92, 1.055 * pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}

void main() {
    vec4 color = texture2D(textureSampler, vUV);
    vec4 o = texture2D(occlusionSampler, vUV);
    // Alpha counts samples: none yet (a fresh target) darkens nothing.
    float factor = o.a > 0.5 ? o.r * o.g : 1.0;
    gl_FragColor = vec4(toSrgb(toLinear(color.rgb) * factor), color.a);
}
`;

export const OCCLUSION_SHADER = "molvisOcclusion";
export const OCCLUSION_BLEND_SHADER = "molvisOcclusionBlend";
export const OCCLUSION_COMPOSITE_SHADER = "molvisOcclusionComposite";

export function registerOcclusionShaders(): void {
  Effect.ShadersStore[`${OCCLUSION_SHADER}FragmentShader`] = OCCLUSION;
  Effect.ShadersStore[`${OCCLUSION_BLEND_SHADER}FragmentShader`] = BLEND;
  Effect.ShadersStore[`${OCCLUSION_COMPOSITE_SHADER}FragmentShader`] =
    COMPOSITE;
}
