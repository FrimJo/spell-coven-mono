# Glossary

## Card lookup

**Card identification**: Working out which card a player is pointing at in a video tile, by matching an image of it against the dataset. Started by a click on the card; never automatic.
_Avoid_: detection, scanning, recognition (when meaning the whole flow)

**Card crop**: An upright image of a single card, cut tight to the card's edge, that card identification matches against the dataset. Sleeves and table around the card are not part of it.

**Camera owner**: The player whose camera (webcam or paired phone) produces a video tile. Distinct from the player who clicks the tile to identify a card, who may be anyone in the room.

**Card still**: A full-resolution image the camera owner's device captures on request, cut to a region around the clicked point. Card identification uses it in preference to the video stream, which is lower resolution. The camera owner is told when one is taken.

**Manual search**: Finding a card by typing its name. Always available, and the fallback when card identification fails or is unsure.

**Search history**: A room's list of cards that players have looked up, by manual search or confirmed card identification. Unconfirmed suggestions never enter it.

**Suggestion**: A candidate card shown to the player when card identification is not confident. Becomes the result only when the player picks it.

## Dataset

**Dataset release**: One published, immutable version of the card-image dataset, named by its version id (e.g. `v1aa79943440509ed`).

**Channel**: A named pointer to a dataset release: `latest-dev` or `latest-prod`. Each app environment reads its own channel. Promoting a release means pointing `latest-prod` at it.
