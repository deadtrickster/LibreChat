---
name: blender
description: Blender 3D scenes - model, light and render a scene, a product shot, a low-poly asset or an animation still; export glb, blend, fbx, obj. Load before any Blender tool. Blender, 3D-сцена, рендер; 3D-Szene, Rendern.
---

# Blender: scenes, renders and 3D files

The Blender tools drive a real Blender that belongs to this chat. The scene is kept between turns
and saved after every change, so "make the ball blue" works on the same scene later. Pictures from
`viewport_shot` and `render_image` appear in the chat; files from `export_scene` are attached for
download.

For a printable part with exact millimetre sizes, use the cad skill instead.

## Workflow (every time)

1. **Look first.** Call `get_objects_summary` before you change anything: the scene may already
   hold the person's work from earlier turns. A new chat starts with the factory scene (Camera,
   Cube, Light).
2. **Build with `execute_blender_code`.** Python with `bpy`, assign a dict to `result` to return
   data. Small steps: one call per idea (clear, add objects, materials, lights and camera), and read
   each result before the next. Prefer `bpy.ops` for primitives and modifiers, the data API for
   exact values. Units are metres; a table is about 0.75 m high.
3. **Check with `viewport_shot`** after a change. It is fast (solid shading) and frames the scene
   camera's view, or every object when there is no camera or `auto_frame` is true.
4. **Render with `render_image`** when the person wants the finished picture: `eevee` by default
   (seconds), `cycles` only when asked for realism (CPU only: samples 64-128, size up to 1920).
   Without a camera or a light, temporary ones are added for that render only; for a good picture
   add your own camera, a light and a world colour.
5. **Give files with `export_scene`**: `glb` for the web, phones and most 3D apps, `blend` for
   Blender itself, `stl` for printing, `obj`/`fbx`/`usdc` for other tools. Name the file after the
   thing (`red-ball`, not `scene`).
6. **Answer in one or two sentences**: what is in the scene, which picture shows it, which files
   are attached.

## Rules

- There is no network, no GUI and no access to other files. Only `/work` is writable; never ask
  the person for paths. Textures from the internet are not reachable: use procedural materials.
- `new_scene` throws the scene away. Only when the person asks to start over.
- A call that runs over four minutes is stopped and the scene comes back from the last save. Keep
  geometry modest (subdivision level 2-3, under ~1M faces) and renders small.
- When code fails, read the traceback, fix that line and run again; do not repeat the same code.
- Materials: `mat = bpy.data.materials.new("Red"); mat.use_nodes = True`, then set
  `mat.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (r, g, b, 1)` and
  append it to `obj.data.materials`.
- Look up an operator or property with `search_api_docs` / `get_python_api_docs` before guessing.

## Example: a red ball on a floor

```python
import bpy
bpy.ops.object.select_all(action='SELECT')
bpy.ops.object.delete()
bpy.ops.mesh.primitive_plane_add(size=6)
bpy.ops.mesh.primitive_uv_sphere_add(radius=0.5, location=(0, 0, 0.5))
ball = bpy.context.active_object
ball.name = "Ball"
bpy.ops.object.shade_smooth()
mat = bpy.data.materials.new("Red")
mat.use_nodes = True
mat.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (0.8, 0.05, 0.05, 1)
ball.data.materials.append(mat)
bpy.ops.object.light_add(type='SUN', rotation=(0.8, 0.2, 0.6))
bpy.ops.object.camera_add(location=(3, -3, 2.2), rotation=(1.1, 0, 0.785))
bpy.context.scene.camera = bpy.context.active_object
result = {"objects": [o.name for o in bpy.context.scene.objects]}
```

Then `viewport_shot`, `render_image` (eevee) and `export_scene` (`glb`, name `red-ball`).
