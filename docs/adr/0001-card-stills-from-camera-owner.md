# Card identification uses card stills from the camera owner, matched on the clicker's device

Every published camera track is capped at 720p, and LiveKit's adaptive stream scales remote tiles down further, which gave poor accuracy in earlier attempts. So when a player clicks a card in any video tile (their own or an opponent's), their client asks the camera owner's device, over LiveKit RPC, for a **card still**. The owner's device captures a full-resolution image (`ImageCapture.takePhoto()` where supported), cuts it to a region around the click and sends it back as a LiveKit byte stream. Nothing is stored on a server. Cropping and matching then run on the clicker's device, in a Web Worker. If no still arrives within ~2 s, the clicker falls back to the frame it already has from the stream. The owner's device answers without asking, but shows a toast so the owner knows their camera was captured.

## Considered options

- **Use the received stream frame only**: simplest, but limited to 720p or lower, and the earlier attempt using it gave poor results.
- **Upload stills to Convex file storage**: slower, and leaves stored copies of camera imagery behind.
- **Run identification on the camera owner's device**: makes one player's lookup depend on another player's device having the dataset and the compute to spare.
- **Server-side recognition**: out of scope; no server cost or image upload for this feature.
