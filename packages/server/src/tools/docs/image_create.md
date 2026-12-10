# image_create

Makes and edits pictures and layered vector SVGs with the image model the owner chose. That model sees the pictures and videos you give it: a picture or screenshot into an SVG, a video or YouTube link into a picture or poster. It also upscales, splits pictures into layers, cuts out objects and makes maps.

For any SVG (an icon, a logo, a copy of a picture, screenshot or drawing) and for anything made from a picture or a video, call `image_create` with the file in `inputs` (or the link in `youtube_link`): the image model sees the file itself, even when your own model cannot. Writing SVG by hand or tracing is the fallback for when this model cannot do it (the call says so at once). For an exact copy, a user-interface screenshot or a dense layout, set `effort: "high"`.

**The engine owns the delivery; the words are yours.** Call the tool and say your line in this turn; the finished files arrive in the chat on their own, in their own message with no caption.

## Parameters

- **description** (string, required except for `upscale`): what the picture should show, in plain English: subject, setting, composition, mood, style, lighting, colors, details. To change a picture, describe the change. For `cut_out` name the objects; for `map` name the map ("depth map"). For several versions, ask in words ("four different versions, as four separate images"). No image-model flags (`--ar 16:9`, `--v 6`).
- **title** (string, optional): 2 to 6 plain words, used as the file name (`coffee shop sunset`). No extension: the engine adds the right one. Cut at 50 characters.
- **aspect_ratio** (string, optional): width:height, one of `1:1`, `16:9`, `9:16`, `4:3`, `3:4`, `3:2`, `2:3`, `5:4`, `4:5`, `21:9`, `4:1`, `1:4`, `8:1`, `1:8`. Defaults to `1:1`, or with inputs to their own shape. Not used for upscale, mask edits, layers, cut_out or map.
- **style_hint** (string, optional): a style such as `photorealistic`, `watercolor`, `pixel art`, appended to the description.
- **format** (string, optional): `svg` for a vector drawing with editable shapes and text; it comes with a PNG preview. Leave it out for a picture: the model picks the picture type (on a direct Google connection an opaque picture is JPEG, a see-through one PNG). `png` or `jpeg` does not change what the model sends (the Dojo does not convert); the result says which type came back.
- **transparent** (boolean, optional): `true` for a see-through background; the picture comes back as PNG. Works with svg too, not with jpeg.
- **size** (string, optional): `1K` (default), `2K`, `4K` or `8K`, or `WIDTHxHEIGHT` in pixels such as `1200x800` (512 to 2048 a side, no `aspect_ratio`; for a shape outside that, such as a long strip, leave size out and pass the nearest `aspect_ratio`). Bigger costs more and takes longer. SVG is made at 2K at most.
- **inputs** (list of strings, optional): full paths of pictures or videos to work from: the Path line of an attachment, a file you were told a picture was saved at, any file on this Mac. Up to 14 pictures. Pictures: PNG, JPEG, WEBP, HEIC, HEIF (no SVG: for an SVG made earlier, pass its PNG preview). Videos: MP4, MOV, MPEG, WEBM, WMV, 3GP, FLV. No sound files.
- **youtube_link** (string, optional): one public YouTube link to work from.
- **mask** (string, optional): full path of a black-and-white PNG the same size as the one picture in `inputs`; white marks what to change. The result keeps the picture's own size and shape.
- **task** (string, optional): `make` (default), `upscale` (each input picture made bigger and sharper, one result each in its own type; `size` 2K, 4K or 8K, default 2K; 8K takes one picture per call and only one of at least 2K, so upscale to 2K first), `layers` (the input picture split into 3 or more PNG layers, the filled-in background first), `cut_out` (the objects named in description, one PNG each in the order named, each centred and enlarged on a see-through canvas, so they do not line up with the original), `map` (a map of the input picture, such as a depth map, as a JPEG picture).
- **web_search** (boolean, optional): `true` to let the model look things up on Google Search first, for pictures of current facts such as today's weather or a recent event. Not with svg, a mask or upscale. A search may add a small Google charge the Dojo does not see.
- **effort** (string, optional): how hard the model thinks: `low` is fastest and plainest, `normal` (default) is in between, `high` is slowest and most exact; use `high` for user-interface screenshots, dense layouts and layers. Roughly, high takes several times as long as low, and cost grows with effort. Used only where the model has a thinking control; upscale ignores it.

## What the chosen model can do

Not every image model, or every connection to it, can do everything above. Never tell the person "the tool only does PNG" or any other limit from memory: ask for what they want. If the model cannot do it, or the Dojo does not know whether it can, the call returns at once, before anything is made or charged, with what it is known to do and, when true, that the same model through a direct Google connection can. Tell the person that in your own words.

## Working from pictures and videos

- To change a picture: put its path in `inputs` and describe the change ("make the sky stormy").
- To change only one area: add a `mask`.
- To combine pictures: put them all in `inputs` and say what goes where.
- To work on a picture you made earlier: you were told where it was saved when it was delivered; pass that path (for an SVG, its PNG preview).

## HOW THE DELIVERY WORKS: the engine delivers the files, you speak in your own words

The engine writes no words in your voice: no acknowledgement and no caption.

1. **The words are yours, and they are what the person gets with the files.** Say ONE short line of your own in this turn ("making that now"). If you say nothing, the person gets bare files (if a person is waiting, the engine asks you for your line).
2. **The delivery is the engine's.** When the result is ready (usually within a minute; SVG, layers, upscales and big sizes can take several minutes) the engine posts it in the chat as its own message with NO caption. You are told it was delivered, where each file was saved, and any note (for example that no SVG came back). Add your own words then only if they help.
3. **You get one more step, text only.** After you call it, no more tools run in this turn (a second generator is refused). There is no later round in which you present the result, and you do not need one.

An SVG arrives as a PNG preview picture plus an "Open in canvas" chip for the SVG file; an SVG with text may load web fonts from the internet, and the note says so. Several versions, layers, cut-outs and upscales of several pictures arrive as several files in one message.

Never name the image model or any internal system to the user. As far as they are concerned, the Dojo made it.

## What the tool result tells you

The call returns at once. It is a receipt, not the result: a `request_id`, where the result will land (on an iMessage turn the engine also texts the files to the person who asked, so never tell them to "check the dashboard"), and a warning if your own model cannot see pictures (then never describe what is "in" the result).

## How to write a good description

You are commissioning an artist. Say: subject, setting, composition, mood, style, lighting, colors and the must-have details. For an SVG logo or icon, say what shapes and what text it carries.

**Bad:** `"A cat"`
**Good:** `"A photorealistic close-up of a ginger tabby cat asleep on a sunlit windowsill, warm afternoon light through sheer white curtains, background softly blurred"`

## What not to do

- No image-model syntax (`--v 6 --ar 16:9`): use the parameters.
- No copyrighted characters, branded work, real named people or unsafe content: the model refuses and the refusal comes back to you.
- Do not send a vague description and wait for a question: nothing comes back to ask. Decide the details, or ask the person first.
- Do not pretend you have the result before it is delivered.
- Do not call again for the same request: each call makes (and charges for) a new result.

## Example calls

    image_create(description: "A minimalist logo: a stylized torii gate with circuit lines in the wood, black and red, no text", title: "dojo torii logo", format: "svg", transparent: true)
    image_create(description: "Put the dog from the first picture into the second picture, sitting on the bench", inputs: ["/path/from/the/attachment/dog.jpg", "/path/park.jpg"], title: "dog in the park")
    image_create(description: "A layered vector copy of this screenshot, one named group per element, text kept as text", inputs: ["/path/from/the/attachment/screenshot.png"], format: "svg", effort: "high", title: "app screen svg")
    image_create(description: "A poster for this video", youtube_link: "https://www.youtube.com/watch?v=VIDEO_ID", aspect_ratio: "2:3", title: "video poster")
    image_create(task: "upscale", size: "4K", inputs: ["/path/photo.png"])

Then write your one line.

## Error cases

- **No image model configured:** the call returns an error at once. Tell the person image generation is unavailable until a model is picked in Settings → Models → Image Generation Model; do not retry.
- **The model cannot do what you asked:** the call returns at once with what it can do. Nothing was made or charged. Tell the person, or call again without what it cannot do.
- **A file in inputs is missing, is a sound file, or is not a picture or video:** the call says which and why; nothing was started.
- **Generation failed** (Google or the provider refused, a key problem, an outage): you get a notice on your next turn naming the reason in plain words; tell the person in your own words, on the channel they asked from. Do not fire the same request again unless they ask.
- **The user pressed stop:** nothing is made and nothing is said. Do not announce it.
- **Delivery failed** (rare): the engine writes a note into the chat with the file path; you may tell the person where the file is.
