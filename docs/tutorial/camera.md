# Camera and viewport

The second concept is the **camera**. The molecule lives in a 3-D scene, while
the browser shows a 2-D canvas. The camera defines the position, target,
projection, and clipping range used to make that image.

## Orbit changes the view, not the molecule

MolVis uses an orbit camera for ordinary viewing. It points at a target near the
structure and moves on a sphere around that target.

| Action | Default input                    | What changes                                               |
| ------ | -------------------------------- | ---------------------------------------------------------- |
| Orbit  | Left-drag                        | Camera direction around the target                         |
| Pan    | Middle-drag or Shift + left-drag | Camera target                                              |
| Zoom   | Mouse wheel or trackpad scroll   | Camera distance / orthographic scale                       |
| Fit    | `F`                              | Target and distance calculated from current visible bounds |

None of these operations changes atomic coordinates. If you export the
structure after orbiting, its coordinates are identical. A screenshot changes
because screenshots capture the camera view.

## Set a camera pose

With `lookAtCamera` in TypeScript or `camera.look_at` in Python, give
`position` and `target` as distinct points with three finite coordinates each.
Omit `up` to keep the current up direction. For a view straight down the Z axis
on a Z-up scene, supply a different up direction, for example
`camera.look_at([0, 0, 10], [0, 0, 0], up=[0, 1, 0])`. The up vector must have
three finite components, be nonzero, and point neither along nor directly
against the viewing direction.

`setCameraPose` and `camera.set_pose` accept a target with three finite
coordinates and a finite, positive radius. Invalid poses report the offending
field and leave the current view unchanged.

## Keyframe camera paths

Between keyframes, the camera orbits its target. When a direct arc would
point the camera along its up axis, the camera turns around that axis and
changes elevation gradually to keep the image upright.
For example, two views on opposite sides of a molecule at a distance of 10 Å
produce a half-turn that stays 10 Å from the target. The up vector selects
the plane of that half-turn. Add an intermediate view to choose a different
route. The target and camera distance change linearly between keys. If either
key places the camera at its target, the camera moves in a straight line for
that segment.

## Why `F` matters

Fit is more than a convenient zoom shortcut. MolVis computes bounds from the
currently rendered atoms (including their radii), chooses a stable view, and
sets near/far clipping planes large enough for the structure. Use `F` after:

- loading a structure with a very different size;
- filtering most atoms through the pipeline;
- switching to a representation with much larger radii;
- deciding that the periodic box should participate in framing.

## Perspective and depth

In perspective projection, distant atoms appear smaller. Lighting, overlap,
and motion provide additional depth cues. This is why a slow rotation is useful
in a read-only documentation example: it reveals topology that a single static
angle can hide.

Atom labels and text annotations disappear when their anchors move behind the
camera or outside its near and far clipping planes. They reappear when you bring
the anchors back into view in either perspective or orthographic projection.

In orthographic projection, resizing the viewer keeps the same vertical
span and camera target. Opening a sidebar shows less of the scene on either
side while atoms keep their proportions.

## Preview and capture a turntable

In Stage, `animator.play(animator.buildTurntable({ duration: 4 }))` previews
one turn every four seconds. Use `app.world.cameraAnimator` for `animator`
and call `animator.stop()` to return to the interactive camera.

For deterministic capture, `await app.exportTurntable({ duration: 4, fps: 24 })`
stops any preview and returns 96 image data URLs. Stage rounds
`duration × fps` to the nearest integer with a minimum of one frame. Frame
`i` samples normalized time `i / frameCount`, starting at zero and excluding
the repeated endpoint. The main camera and lighting return even if capture fails.

Duration in seconds and capture fps must be finite and positive. Orbit
parameters must be finite. A keyframe track needs at least two strictly
increasing times in `[0, 1]`. Stage rejects invalid schedules and counts above
4,294,967,295 (the JavaScript array limit) before switching cameras.

## Checkpoint

If an atom appears in a different screen position after orbiting, ask whether
its **world coordinate** changed or only its **projection** changed. In View
mode, only the projection changed.

Next, keep the frame and camera conceptually fixed while changing only the
[molecular representation](representations.md).
