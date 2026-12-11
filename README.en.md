[日本語](README.md) | **English**

# Live2D-like Character Viewer

A browser viewer that animates an illustration in the style of Live2D. The illustration was split into part images, and each part is deformed as a mesh in real time.

**Demo: https://kumi0708.github.io/Live2D-like/**

The face and eyes follow the mouse, and blinking, breathing and the swaying of hair and wings run automatically. Click to make her hop; drag to shake her.

## Background

On December 8, 2026, Google released the image model **Nano Banana 3**. One of its new features splits an image into layers. According to the official blog, it separates a flat image into layers such as the background, objects and text, and fills in what was hidden behind each piece ([Google blog](https://blog.google/innovation-and-ai/models-and-research/gemini-models/nano-banana-3/), [TechCrunch](https://techcrunch.com/2026/12/08/googles-new-image-model-nano-banana-3-brings-non-destructive-editing-chops-with-support-for-layers/)).

I used this feature to split a single illustration (`all.png`) into parts (`img/01–05.png`) and tried animating them Live2D-style.

Post that inspired this: https://x.com/de_nier_ai/status/2130450398960091426

### What the split parts looked like

- All five parts were 756×1344 transparent PNGs. The original `all.png` is 1086×1448, so both size and aspect ratio differ.
- Stacking the parts does not reproduce the original layout. The scale needed to fit each part back onto the original ranged from 0.53 to 1.08 (see "Layout estimation" below).
- Hidden areas were filled in. For example, the face part includes the full shape of the head that the hair covers.

| Image | Content | How the app uses it |
|---|---|---|
| `img/01.png` | Wings (left and right) and tail | Cut by region into three parts that move independently |
| `img/02.png` | Legs and skirt | Skirt sway |
| `img/03.png` | Torso and both arms | Breathing, body turn, arm and hand motion |
| `img/04.png` | Face | Head turn, eye open/close, eyeball motion, mouth open/close |
| `img/05.png` | Hair (with horns and ribbons) | Turns with the face; twin tails and bangs sway |

## Running it

Open the demo page above. To run it locally, run the following in the repository folder and open http://127.0.0.1:8931/.

```bash
python3 -m http.server 8931
```

Opening `index.html` directly (`file://`) does not work because the images cannot be loaded (see the end of "How it works").

## Controls

- **Move the mouse**: the face, eyes and body turn toward it (after 4 seconds without movement she slowly looks around)
- **Click**: she hops, blinks and flaps her wings hard
- **Drag**: pull her around. On release a spring brings her back, and the hair, tail and skirt swing from inertia
- **Parameter sliders**: moving one pins that value (shown in pink). Double-click to return it to automatic
- **Talk**: the mouth opens and closes at random
- **Show mesh**: shows the triangle meshes used for deformation
- **Layout edit mode**: click a part to select it, drag to move, wheel to scale, Shift + wheel to rotate. The layout is saved in the browser (localStorage) and can be exported and imported as JSON
- **Overlay reference (all.png)**: shows the original illustration semi-transparently to check the layout

## How it works

### Overview

- Written in plain HTML / CSS / JavaScript with **WebGL 1.0**, with no external libraries and no build step.
- **The Live2D Cubism SDK is not used.** The app borrows Live2D's ideas (parameters, deformers, physics) and implements similar motion from scratch. It is not compatible with Cubism model files such as `.moc3`. Live2D is a trademark of Live2D Inc.; this project is not affiliated with the company.

| File | Role |
|---|---|
| `index.html` / `style.css` | Page and control panel |
| `js/model.js` | Part layout, rig coordinates (eyes, mouth, sway roots, etc.) and the parameter list |
| `js/main.js` | Mesh generation, deformation, physics, automatic animation, WebGL rendering, UI |
| `tools/fit_parts.py` | Script that estimates how to place each part onto `all.png` |

### Mapping to Live2D concepts

In Live2D Cubism, artwork is turned into meshes called ArtMeshes, which are moved by deformers. A **warp deformer** changes shape by moving mesh vertices, and a **rotation deformer** rotates its contents; the two are combined in parent-child hierarchies. Deformers are bound to parameters such as face tilt and deform according to the parameter value ([Live2D manual: About Deformers](https://docs.live2d.com/en/cubism-editor-manual/deformer/)).

This app maps those concepts as follows.

| Live2D concept | Implementation here |
|---|---|
| ArtMesh | A grid-based triangle mesh generated automatically from each part image |
| Warp deformer | Per-part deformation functions (`WARPS`) that move vertices in image coordinates |
| Rotation deformer (hierarchy) | Bone rotations (`root → body → head`) around the waist and the neck |
| Parameters | 18 parameters such as `angleX` and `eyeLOpen` (`PARAMS`), all controllable with sliders |
| Physics | Damped springs that drive the sway of the hair, bangs, tail and skirt |

### 1. Mesh generation

1. Each part image is drawn onto a 2D canvas, and `getImageData` reads the opacity of every pixel. `01.png` is cut by region into the left wing, right wing and tail.
2. A grid is laid over the bounding box of the opaque area, with a fixed spacing (6 px for the face, 8 px for the torso and hair, 10 px for the rest).
3. Only cells that contain opaque pixels are kept, plus a one-cell margin so the edges are not clipped. Each cell becomes two triangles.
4. Without extensions, WebGL 1.0 element indices are 16-bit (`UNSIGNED_SHORT`, up to 65,535 vertices). If a mesh would exceed that, the grid is made coarser.

### 2. Deformation pipeline

Every frame, each vertex is computed on the CPU in this order and uploaded to the GPU with `bufferSubData`.

1. **Warp**: deform the eyes, mouth, hair and so on, still in the part image's pixel coordinates
2. **Part placement**: place the part in scene coordinates with `scene = p + Rotate(r) × s × (image coords − a)` (scene coordinates equal the pixel coordinates of `all.png`)
3. **Bones**: whole-body translation → body rotation around the waist → head rotation around the neck (the head also rises and falls with breathing)

Because warps are written in image coordinates, the eye and mouth positions stay valid even if a part's scale or position is changed in the layout editor.

### 3. The main deformations

- **Head turn (rotation on a sphere)**: the face is treated as a picture on a sphere, so points near the center move most. With u and v as the normalized distance from the sphere's center, the depth is `z = √(1 − u² − v²)` and points are shifted by `Δx = Rx · z · sin θx` and `Δy = −Ry · z · sin θy`. The outline barely moves while the eyes, nose and mouth shift toward the direction of the turn, which reads as a 3D turn. The effect fades out toward the bottom so the neck stays still.
- **Hair turn**: uses the same sphere formula but moves 1.15 times as much as the face, because the hair is in front of it. Since the face and hair images have different scales, the amount is corrected by the scale ratio so both move equally on screen. The twin tails move together with their roots so they do not stretch.
- **Blinking and mouth**: the eye (or mouth) is treated as a tilted ellipse, and points inside it are squashed vertically toward the eyelid line. Squashing all the way would make the line disappear, so about 10% of the height is kept for the eyes and about 12% for the mouth; the dark lash line remains and reads as a closed eye. Outside the ellipse, a smoothstep falloff lets the surrounding skin stretch to fill the gap. The squash never reverses the vertical order of points, so the mesh never folds over. For the mouth the falloff is narrower so the jaw line is not pulled.
- **Eyeball motion**: only the inside of the ellipse (around the iris) is shifted slightly.
- **Twin tail, tail and wing sway**: rotation around the root, with the angle growing with the distance from the root (for the twin tails, the distance ratio to the power of 1.3). The root stays fixed and the tip bends the most.
- **Arms**: the pointing hand rotates only near the wrist. The outstretched arm combines a rotation at the wrist with a rotation at the shoulder.
- **Breathing and skirt**: the chest and above rise slightly; the skirt shifts sideways, increasing from the waist to the hem.

### 4. Physics (swaying parts)

Swaying parts follow a damped spring, `x'' = k (target − x) − c x' + force`. Integration uses semi-implicit Euler (velocity first), and the frame time is capped at 50 ms to keep it stable.

- **Twin tails**: when the head tilts, the target is the opposite angle, so the hair keeps hanging down as if pulled by gravity. The speed of head turns and of dragging is added as an external force.
- **Bangs, skirt and tail**: pushed by the face's rotation speed and the drag speed, so they lag behind and swing.
- **Body movement**: after a drag, a spring pulls her back to her original position. A click gives her an upward velocity so she hops.

### 5. Automatic animation

- **Gaze**: the head angle (up to ±30°) is derived from the mouse position and followed smoothly. Head tilt and body turn are linked to it slightly.
- **Blinking**: at random intervals of 1.8 to 5.3 seconds, with a 20% chance of an immediate second blink.
- **Breathing**: a 3.6-second cycle.
- **Talking**: the mouth opening changes at random every 0.07 to 0.19 seconds.

### 6. Rendering

- Textures are uploaded with premultiplied alpha (`UNPACK_PREMULTIPLY_ALPHA_WEBGL`) and blended with `blendFunc(ONE, ONE_MINUS_SRC_ALPHA)`. This prevents dark fringes on the semi-transparent edges of the parts.
- Draw order, from back to front: tail → wings (left, right) → face → torso → legs → hair. Drawing the face behind the torso hides the neck behind the collar.

### 7. Layout estimation (`tools/fit_parts.py`)

The split parts do not match the original layout or scale, so the placement that overlays them onto `all.png` was estimated automatically.

1. **Coarse search**: `all.png` is downscaled to 1/4, and each part is transformed for every combination of scale and rotation. The squared error over opaque pixels is computed for every translation at once using the FFT (fast Fourier transform), and the position with the smallest error is chosen.
2. **Refinement**: points are sampled from the part's opaque pixels, and the scale, rotation and position are adjusted step by step to reduce the color difference from the original (coordinate descent). The color difference is capped to limit the effect of pixels hidden behind other parts.
3. **Special case for the face**: the face is largely hidden by the hair, so color matching did not work. Its scale, rotation and translation were instead solved by least squares from three corresponding points: the left eye, the right eye and the mouth.

Estimated scale and rotation needed to match `all.png`:

| Part | Scale | Rotation |
|---|---|---|
| Wings (left, right) and tail | 1.07 | about 0° |
| Legs and skirt | 1.08 | about 0° |
| Hair | 1.07 | 0° |
| Torso and arms | 0.86 | about 0° |
| Face | 0.53 | −0.4° |

The script requires Python 3, numpy and Pillow.

```bash
python3 tools/fit_parts.py
```

### 8. Why `file://` does not work

WebGL does not let a page use images from another origin as textures directly. This security restriction stops pages from reading pixels they should not see, and major browsers introduced it in 2011 ([Chromium Blog](https://blog.chromium.org/2011/07/using-cross-domain-images-in-webgl-and.html), [Mozilla Hacks](https://hacks.mozilla.org/2011/06/cross-domain-webgl-textures-disabled-in-firefox-5/)). Browsers do not treat files opened via `file://` as the same origin, so uploading the images as textures, and reading them with `getImageData` on a 2D canvas, are refused. Serving the files over `http(s)://`, from a local server or GitHub Pages, puts the page and the images on the same origin and makes it work.

## Limitations

- The eyes and mouth are baked into a single image, so blinking and mouth movement are done by squashing them vertically. Artwork that was never drawn, such as a dedicated closed-eye drawing, cannot be shown.
- Large angles stretch the artwork and look unnatural, so the angles are kept modest.
- The positions of the eyes, mouth and sway roots are set by hand for this illustration (`rig` in `js/model.js`). Using a different illustration requires adjusting these coordinates.

## References

- [Nano Banana 3 brings precise creative control to your images (Google blog)](https://blog.google/innovation-and-ai/models-and-research/gemini-models/nano-banana-3/)
- [Google's new image model Nano Banana 3 brings non-destructive editing chops with support for layers (TechCrunch)](https://techcrunch.com/2026/12/08/googles-new-image-model-nano-banana-3-brings-non-destructive-editing-chops-with-support-for-layers/)
- [About Deformers (Live2D Cubism manual)](https://docs.live2d.com/en/cubism-editor-manual/deformer/)
- [Cross-domain images in WebGL (Chromium Blog, 2011)](https://blog.chromium.org/2011/07/using-cross-domain-images-in-webgl-and.html)
- [Cross-domain WebGL textures disabled in Firefox 5 (Mozilla Hacks, 2011)](https://hacks.mozilla.org/2011/06/cross-domain-webgl-textures-disabled-in-firefox-5/)
- Post that inspired this: https://x.com/de_nier_ai/status/2130450398960091426
- Compatible player: [LivLiv Player](https://github.com/livliv-dev/player) (Apache-2.0, WebGL2) supports loading `js/model.js` (`crop` and affine layout) with `img/*.png` directly in its [browser importer](https://livliv-dev.github.io/player/example/import.html) (`@livliv-dev/player/import`).
