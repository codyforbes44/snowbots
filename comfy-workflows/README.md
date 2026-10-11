# Comfy workflows

Each `*.json` here is a ComfyUI graph in **API format** (ComfyUI → Settings → enable Dev mode → *Save (API Format)*).
Reference it in a media chain as `comfy:<file-name-without-.json>`, e.g. `MEDIA_CHAIN_MATURE=comfy:txt2img-sdxl`.

Placeholders (substituted anywhere in the graph; a value that is exactly `"{{x}}"` becomes a number/object):

| Placeholder | Value |
|---|---|
| `{{prompt}}` | Art-director prompt (identity block + scene) |
| `{{negative}}` | SnowBots safety negative (age-regression guard + quality). Always wire it into the negative conditioning. |
| `{{seed}}`, `{{width}}`, `{{height}}` | Per job |
| `{{checkpoint}}` / `{{lora}}` | `COMFY_CHECKPOINT` / `COMFY_LORA` env |
| `{{ref_image}}` | First character-sheet reference, uploaded as a Comfy asset (use in a LoadImage / IP-Adapter / PuLID input) |

`txt2img-sdxl.json` is a minimal core-nodes template (no identity lock). For consistent faces, train/import a per-character
LoRA (Comfy Cloud imports from Hugging Face/Civitai on Creator plans) or export a workflow that uses `{{ref_image}}`.
