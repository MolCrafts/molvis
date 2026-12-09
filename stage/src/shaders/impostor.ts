import { Effect } from "@babylonjs/core";

const SPHERE_VERTEX = `
    precision highp float;

    // Attributes
    attribute vec3 position;
    attribute vec2 uv;
    // Instanced Attributes
    attribute vec4 instanceData; // x, y, z, radius
    attribute vec4 instanceColor;        // r, g, b, a
    attribute vec4 instanceStyle;        // visible, reveal highlight, pick-hidden, reserved

    // Uniforms
    uniform mat4 worldViewProjection;
    uniform mat4 view;
    uniform mat4 projection;
    uniform float outlineWidth;
    
    // Varyings
    varying vec2 vUV;
    varying vec4 vColor;
    varying vec4 vStyle;
    varying vec4 vPickingColor;

    #ifdef PICKING
    // Pick id = layer base (two exact 16-bit halves) + draw instance + 1,
    // written most significant byte first; 0 stays the cleared background.
    uniform float uPickBaseHi;
    uniform float uPickBaseLo;
    vec4 pickColor() {
        uint id = ((uint(uPickBaseHi) << 16u) | uint(uPickBaseLo))
            + uint(gl_InstanceID) + 1u;
        return vec4(
            float(id >> 24u),
            float((id >> 16u) & 255u),
            float((id >> 8u) & 255u),
            float(id & 255u)
        ) / 255.0;
    }
    #endif
    varying vec3 vSphereCenter; // View space
    varying float vSphereRadius;
    varying float vOuterRadius;
    varying vec3 vViewPosition; // View space position of the quad fragment

    void main() {
        vec3 centerWorld = instanceData.xyz;
        float radius = instanceData.w;
        float outerRadius = radius * (1.0 + max(outlineWidth, 0.0));

        // Calculate view space center
        vec4 centerView4 = view * vec4(centerWorld, 1.0);
        vec3 centerView = centerView4.xyz;
        
        // Billboard logic in View Space
        // Quad vertices are usually -0.5 to 0.5. 
        // We scale by radius * 2 to cover diameter.
        
        vec3 offset = position * (outerRadius * 2.0);
        
        // The Quad is axis aligned in View Space (facing camera -Z)
        vec3 posView = centerView + offset;
        
        #ifdef FAR_LOD
        // No per-pixel depth here: put the quad at the front of its sphere
        // or stick, so neighbours occlude it as their surfaces would.
        posView += normalize(-centerView) * outerRadius;
        #endif
        gl_Position = projection * vec4(posView, 1.0);
        
        vUV = uv;
        vColor = instanceColor;
        vStyle = instanceStyle;
        #ifdef PICKING
        vPickingColor = pickColor();
        #else
        vPickingColor = vec4(0.0);
        #endif
        vSphereCenter = centerView;
        vSphereRadius = radius;
        vOuterRadius = outerRadius;
        vViewPosition = posView; 
    }
`;

const SPHERE_FRAGMENT = `
precision highp float;
#ifdef GL_EXT_frag_depth
#extension GL_EXT_frag_depth : enable
#endif

// Uniforms
uniform mat4 projection;
uniform float uPickingEnabled; // 1.0 = Picking Mode

// Lighting Uniforms (MUST be view-space, normalized)
uniform vec3 lightDir;
uniform float lightAmbient;
uniform float lightDiffuse;
uniform float materialSpecular;
uniform float materialSpecularPower;
uniform vec3 backgroundColor;
uniform float materialShadingMode; // 0 = lit, 1 = illustrative, 2 = flat
uniform float outlineWidth;

// Varyings
varying vec2 vUV;
varying vec4 vColor;
varying vec4 vStyle;
varying vec4 vPickingColor;
varying vec3 vSphereCenter; // View-space center
varying float vSphereRadius;
varying float vOuterRadius;

// IEC 61966-2-1 linear → sRGB (per channel). Lighting runs in linear space.
vec3 linearToSrgb(vec3 c) {
    vec3 lo = c * 12.92;
    vec3 hi = 1.055 * pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055;
    bvec3 useLo = lessThanEqual(c, vec3(0.0031308));
    return vec3(
        useLo.x ? lo.x : hi.x,
        useLo.y ? lo.y : hi.y,
        useLo.z ? lo.z : hi.z
    );
}

void main() {
    if (vColor.a < 0.01) discard;
    #ifdef GBUFFER
    // Only opaque geometry occludes and receives occlusion.
    if (vColor.a < 0.99) discard;
    #endif
    // Map uv [0,1] -> [-1,1]
    vec2 coord = vUV * 2.0 - 1.0;

    vec2 radial = coord * vOuterRadius;
    float radialDistance = length(radial);
    if (radialDistance > vOuterRadius) discard;
    float aa = max(fwidth(radialDistance), vSphereRadius * 0.002);
    #ifdef FAR_LOD
    float outlineMask = 0.0;
    #else
    float outlineMask = outlineWidth > 0.001
        ? smoothstep(vSphereRadius - aa, vSphereRadius + aa, radialDistance)
        : 0.0;
    #endif
    float hitRadius = outlineMask > 0.5 ? vOuterRadius : vSphereRadius;
    float normalizedR2 = dot(radial, radial) / (hitRadius * hitRadius);
    float z = sqrt(max(0.0, 1.0 - normalizedR2));

    // Determine Handedness from Projection Matrix (col 2, row 3)
    // LHS: 1.0, RHS: -1.0
    float orientation = (projection[2][3] > 0.0) ? -1.0 : 1.0;

    // Surface point on sphere in VIEW space
    vec3 P = vec3(
        vSphereCenter.x + radial.x,
        vSphereCenter.y + radial.y,
        vSphereCenter.z + z * hitRadius * orientation
    );

    // Depth Correction
    float surfaceZ = P.z;

    float clipZ = projection[2][2] * surfaceZ + projection[3][2];
    float clipW = projection[2][3] * surfaceZ + projection[3][3];
    float ndcZ = clipZ / clipW;
    float depth = (ndcZ + 1.0) * 0.5;

    // The far LOD keeps the quad's depth: without a per-pixel depth write
    // the GPU can reject hidden fragments before shading them.
    #ifndef FAR_LOD
    #ifdef GL_EXT_frag_depth
    gl_FragDepthEXT = depth;
    #else
    gl_FragDepth = depth;
    #endif
    #endif

    // Picking Mode Output
    if (uPickingEnabled > 0.5) {
        if (vStyle.x < 0.5 && vStyle.z < 0.5) discard;
        gl_FragColor = vPickingColor;
        return;
    }

    // Representation visibility is evaluated after picking. This lets the
    // skeletal model keep its invisible atom topology fully interactive.
    if (vStyle.x < 0.5 && vStyle.y < 0.5) discard;

    // Normal Rendering
    // View-space normal consistent with P
    vec3 normal = normalize(P - vSphereCenter);
    #ifdef GBUFFER
    // View-space normal and depth for ambient occlusion and shadows.
    gl_FragColor = vec4(normal, P.z);
    return;
    #endif

    // Lighting vectors in VIEW space
    vec3 L = normalize(lightDir);
    vec3 V = normalize(-P); // from surface point to camera (origin)
    float diffuse = max(dot(normal, L), 0.0);

    // Blinn-Phong specular (more stable than reflect)
    vec3 H = normalize(L + V);
    #ifdef FAR_LOD
    float spec = 0.0;
    #else
    float spec = materialSpecularPower > 0.0
        ? pow(max(dot(normal, H), 0.0), materialSpecularPower) * materialSpecular
        : materialSpecular;
    #endif

    vec3 finalColor;
    if (materialShadingMode < 0.5) {
        finalColor = vColor.rgb * (lightAmbient + diffuse * lightDiffuse) + vec3(1.0) * spec;
    } else if (materialShadingMode < 1.5) {
        vec3 key = normalize(vec3(-0.45, 0.55, 0.72));
        float illustrationLight = smoothstep(-0.2, 0.9, dot(normal, key));
        float highlight = pow(max(dot(normal, normalize(key + V)), 0.0), 28.0);
        finalColor = vColor.rgb * mix(0.62, 1.12, illustrationLight)
            + vec3(1.0) * highlight * 0.18;
    } else {
        finalColor = vColor.rgb;
    }

    if (outlineMask > 0.001) {
        float backgroundLuma = dot(backgroundColor, vec3(0.2126, 0.7152, 0.0722));
        vec3 outlineColor = backgroundLuma > 0.42
            ? vColor.rgb * 0.16
            : mix(vColor.rgb, vec3(1.0), 0.72);
        finalColor = mix(finalColor, outlineColor, outlineMask);
    }
    // Lighting is done in linear (palette colors are linear RGB). Encode
    // to sRGB for the framebuffer so carbon on a light canvas stays a
    // readable grey rather than near-black (missing gamma was the
    // "black particles" look).
    gl_FragColor = vec4(linearToSrgb(finalColor), vColor.a);
}
`;

const BOND_VERTEX = `
    precision highp float;

    // Attributes
    attribute vec3 position;
    attribute vec2 uv;
    // Instanced Attributes
    attribute vec4 instanceData0; // center xyz, radius
    attribute vec4 instanceData1; // dir xyz, length
    attribute vec4 instanceColor0; // r, g, b, a
    attribute vec4 instanceColor1; // r, g, b, a
    attribute vec4 instanceSplit;  // split offset (x)

    // Uniforms
    uniform mat4 view;
    uniform mat4 projection;
    uniform float outlineWidth;

    // Varyings
    varying vec2 vUV;
    varying vec4 vColor0;
    varying vec4 vColor1;
    varying vec4 vPickingColor;

    #ifdef PICKING
    // Pick id = layer base (two exact 16-bit halves) + draw instance + 1,
    // written most significant byte first; 0 stays the cleared background.
    uniform float uPickBaseHi;
    uniform float uPickBaseLo;
    vec4 pickColor() {
        uint id = ((uint(uPickBaseHi) << 16u) | uint(uPickBaseLo))
            + uint(gl_InstanceID) + 1u;
        return vec4(
            float(id >> 24u),
            float((id >> 16u) & 255u),
            float((id >> 8u) & 255u),
            float(id & 255u)
        ) / 255.0;
    }
    #endif
    varying float vSplit;
    varying vec3 vCenterView;
    varying vec3 vDirView;
    varying float vRadius;
    varying float vOuterRadius;
    varying float vHalfLen;
    varying vec3 vPosView;

    void main() {
        vec3 centerWorld = instanceData0.xyz;
        float radius = instanceData0.w;
        float outerRadius = radius * (1.0 + max(outlineWidth, 0.0));
        vec3 dirWorld = instanceData1.xyz;
        float bondLen = instanceData1.w;
        // The second periodic-image slot is a zero-length placeholder when
        // the bond does not cross the cell. Clip it; a length of 0 would
        // otherwise leave a disk of the bond radius on the atom.
        if (bondLen < 1.0e-4) {
            // Every varying is written on this path too. An early return
            // that leaves them unset is dropped by some ANGLE translators,
            // which would take the whole bond mesh down with the placeholder.
            vUV = uv;
            vColor0 = vec4(0.0);
            vColor1 = vec4(0.0);
            vPickingColor = vec4(0.0);
            vSplit = 0.0;
            vCenterView = vec3(0.0);
            vDirView = vec3(0.0, 1.0, 0.0);
            vRadius = 0.0;
            vOuterRadius = 0.0;
            vHalfLen = 0.0;
            vPosView = vec3(0.0);
            gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
            return;
        }

        vec3 centerView = (view * vec4(centerWorld, 1.0)).xyz;
        vec3 dirView = normalize((view * vec4(dirWorld, 0.0)).xyz);
        vec3 viewDir = normalize(-centerView);

        vec3 right = normalize(cross(dirView, viewDir));
        if (length(right) < 1e-6) {
            right = normalize(cross(dirView, vec3(0.0, 1.0, 0.0)));
        }

        float halfLen = bondLen * 0.5;

        vec3 posView = centerView
            + right * (position.x * outerRadius * 2.0)
            + dirView * (position.y * (bondLen + outerRadius * 2.0));

        #ifdef FAR_LOD
        // No per-pixel depth here: put the quad at the front of its sphere
        // or stick, so neighbours occlude it as their surfaces would.
        posView += normalize(-centerView) * outerRadius;
        #endif
        gl_Position = projection * vec4(posView, 1.0);

        vUV = uv;
        vColor0 = instanceColor0;
        vColor1 = instanceColor1;
        #ifdef PICKING
        vPickingColor = pickColor();
        #else
        vPickingColor = vec4(0.0);
        #endif
        vSplit = instanceSplit.x;
        vCenterView = centerView;
        vDirView = dirView;
        vRadius = radius;
        vOuterRadius = outerRadius;
        vHalfLen = halfLen;
        vPosView = posView;
    }
`;

const BOND_FRAGMENT = `
precision highp float;
#ifdef GL_EXT_frag_depth
#extension GL_EXT_frag_depth : enable
#endif

varying vec2 vUV;
varying vec4 vColor0;
varying vec4 vColor1;
varying vec4 vPickingColor;
varying float vSplit;
varying vec3 vCenterView;
varying vec3 vDirView;
varying float vRadius;
varying float vOuterRadius;
varying float vHalfLen;
varying vec3 vPosView;

uniform mat4 projection;
uniform float uPickingEnabled; // 1.0 = Picking

// Lighting Uniforms (MUST be view-space, normalized)
uniform vec3 lightDir;
uniform float lightAmbient;
uniform float lightDiffuse;
uniform float materialSpecular;
uniform float materialSpecularPower;
uniform vec3 backgroundColor;
uniform float materialShadingMode; // 0 = lit, 1 = illustrative, 2 = flat
uniform float outlineWidth;

// IEC 61966-2-1 linear → sRGB (per channel). Lighting runs in linear space.
vec3 linearToSrgb(vec3 c) {
    vec3 lo = c * 12.92;
    vec3 hi = 1.055 * pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055;
    bvec3 useLo = lessThanEqual(c, vec3(0.0031308));
    return vec3(
        useLo.x ? lo.x : hi.x,
        useLo.y ? lo.y : hi.y,
        useLo.z ? lo.z : hi.z
    );
}

bool intersectFiniteCylinder(
    vec3 D,
    vec3 A,
    float radius,
    out float bestT,
    out vec3 bestNormal,
    out float bestS
) {
    vec3 CO = -vCenterView;
    vec3 dPerp = D - A * dot(D, A);
    vec3 mPerp = CO - A * dot(CO, A);

    float a = dot(dPerp, dPerp);
    if (a < 1e-6) return false;

    float b = 2.0 * dot(dPerp, mPerp);
    float c = dot(mPerp, mPerp) - radius * radius;

    float disc = b * b - 4.0 * a * c;
    if (disc < 0.0) return false;

    float sqrtDisc = sqrt(disc);
    float tNear = (-b - sqrtDisc) / (2.0 * a);
    float tFar = (-b + sqrtDisc) / (2.0 * a);
    bestT = 1.0e20;
    bestNormal = vec3(0.0);
    bestS = 0.0;

    // Curved wall candidates.
    if (tNear > 0.0) {
        vec3 candidate = D * tNear;
        float candidateS = dot(candidate - vCenterView, A);
        if (abs(candidateS) <= vHalfLen) {
            bestT = tNear;
            bestS = candidateS;
            bestNormal = normalize(candidate - (vCenterView + A * candidateS));
        }
    }
    if (tFar > 0.0 && tFar < bestT) {
        vec3 candidate = D * tFar;
        float candidateS = dot(candidate - vCenterView, A);
        if (abs(candidateS) <= vHalfLen) {
            bestT = tFar;
            bestS = candidateS;
            bestNormal = normalize(candidate - (vCenterView + A * candidateS));
        }
    }

    // Flat circular end caps. They matter for tube/wire styles where atoms do
    // not cover the endpoints, and also remove the old jagged open-cylinder
    // silhouette at oblique camera angles.
    float capDenominator = dot(D, A);
    if (abs(capDenominator) > 1.0e-6) {
        for (int capIndex = 0; capIndex < 2; capIndex++) {
            float capSign = capIndex == 0 ? -1.0 : 1.0;
            vec3 capCenter = vCenterView + A * (capSign * vHalfLen);
            float capT = dot(capCenter, A) / capDenominator;
            if (capT > 0.0 && capT < bestT) {
                vec3 candidate = D * capT;
                vec3 radial = candidate - capCenter;
                if (dot(radial, radial) <= radius * radius) {
                    bestT = capT;
                    bestS = capSign * vHalfLen;
                    bestNormal = A * capSign;
                }
            }
        }
    }

    return bestT < 1.0e19;
}

void main() {
    if (vColor0.a < 0.01) discard;
    #ifdef GBUFFER
    if (vColor0.a < 0.99 || vColor1.a < 0.99) discard;
    #endif
    // Ray from camera (origin) through this fragment position in view space.
    vec3 D = normalize(vPosView);
    vec3 A = normalize(vDirView);

    float outerT;
    vec3 outerNormal;
    float outerS;
    if (!intersectFiniteCylinder(D, A, vOuterRadius, outerT, outerNormal, outerS)) {
        discard;
    }

    float innerT;
    vec3 innerNormal;
    float innerS;
    bool innerHit = intersectFiniteCylinder(D, A, vRadius, innerT, innerNormal, innerS);
    if (uPickingEnabled > 0.5 && !innerHit) discard;

    #ifdef FAR_LOD
    bool outlineOnly = false;
    #else
    bool outlineOnly = outlineWidth > 0.001 && !innerHit;
    #endif
    float bestT = innerHit ? innerT : outerT;
    vec3 bestNormal = innerHit ? innerNormal : outerNormal;
    float bestS = innerHit ? innerS : outerS;
    vec3 P = D * bestT;             // hit point in VIEW space
    float s = bestS;

    // Depth
    float clipZ = projection[2][2] * P.z + projection[3][2];
    float clipW = projection[2][3] * P.z + projection[3][3];
    float ndcZ = clipZ / clipW;
    float depth = (ndcZ + 1.0) * 0.5;

    // The far LOD keeps the quad's depth: without a per-pixel depth write
    // the GPU can reject hidden fragments before shading them.
    #ifndef FAR_LOD
    #ifdef GL_EXT_frag_depth
    gl_FragDepthEXT = depth;
    #else
    gl_FragDepth = depth;
    #endif
    #endif

    // Picking Mode Output
    if (uPickingEnabled > 0.5) {
        gl_FragColor = vPickingColor;
        return;
    }

    // Normal Rendering
    vec3 normal = normalize(bestNormal);
    #ifdef GBUFFER
    gl_FragColor = vec4(normal, P.z);
    return;
    #endif

    // Lighting vectors in VIEW space
    vec3 L = normalize(lightDir);
    vec3 V = normalize(-P); // from hit point to camera (origin)
    float diffuse = max(dot(normal, L), 0.0);

    // Blinn-Phong specular
    vec3 H = normalize(L + V);
    #ifdef FAR_LOD
    float spec = 0.0;
    #else
    float spec = materialSpecularPower > 0.0
        ? pow(max(dot(normal, H), 0.0), materialSpecularPower) * materialSpecular
        : materialSpecular;
    #endif

    vec4 vColor = (s < vSplit) ? vColor0 : vColor1;
    vec3 finalColor;
    if (materialShadingMode < 0.5) {
        finalColor = vColor.rgb * (lightAmbient + diffuse * lightDiffuse) + vec3(1.0) * spec;
    } else if (materialShadingMode < 1.5) {
        float illustrationLight = smoothstep(-0.35, 0.9, normal.x * -0.45 + normal.y * 0.7 + normal.z * 0.55);
        finalColor = vColor.rgb * mix(0.58, 1.1, illustrationLight);
    } else {
        finalColor = vColor.rgb;
    }

    if (outlineOnly) {
        float backgroundLuma = dot(backgroundColor, vec3(0.2126, 0.7152, 0.0722));
        vec3 outlineColor = backgroundLuma > 0.42
            ? vColor.rgb * 0.16
            : mix(vColor.rgb, vec3(1.0), 0.72);
        finalColor = outlineColor;
    }

    // Same linear → sRGB as the atom impostor (see sphere fragment).
    gl_FragColor = vec4(linearToSrgb(finalColor), vColor.a);
}

`;

let registered = false;

export function registerImpostorShaders(): void {
  if (registered) return;
  Effect.ShadersStore.sphereImpostorVertexShader = SPHERE_VERTEX;
  Effect.ShadersStore.sphereImpostorFragmentShader = SPHERE_FRAGMENT;
  Effect.ShadersStore.bondImpostorVertexShader = BOND_VERTEX;
  Effect.ShadersStore.bondImpostorFragmentShader = BOND_FRAGMENT;
  registered = true;
}
