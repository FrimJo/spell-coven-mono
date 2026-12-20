import type { Participant, Room } from 'livekit-client'
import { Track } from 'livekit-client'

import type { CardStillTransport } from './exchange'

const REQUEST_METHOD = 'spellcoven.cardStill.request'
const STILL_TOPIC = 'spellcoven.cardStill'
const REQUEST_ID_ATTRIBUTE = 'requestId'

function videoTrackOf(
  participant: Participant | undefined,
  trackSid: string,
): MediaStreamTrack | null {
  const track = participant?.trackPublications.get(trackSid)?.track
  return track?.kind === Track.Kind.Video ? track.mediaStreamTrack : null
}

/**
 * Card still messaging over a LiveKit room: requests are RPC calls, stills
 * come back as byte streams sent only to the requester.
 */
export function createLiveKitCardStillTransport(
  room: Room,
): CardStillTransport {
  return {
    localIdentity: () => room.localParticipant.identity,
    localVideoTrack: (trackSid) =>
      videoTrackOf(room.localParticipant, trackSid),
    remoteVideoTrack: (identity, trackSid) =>
      videoTrackOf(room.remoteParticipants.get(identity), trackSid),
    participantName: (identity) =>
      room.remoteParticipants.get(identity)?.name || null,
    async sendRequest(destination, payload) {
      await room.localParticipant.performRpc({
        destinationIdentity: destination,
        method: REQUEST_METHOD,
        payload,
      })
    },
    handleRequests(handler) {
      room.registerRpcMethod(REQUEST_METHOD, async (data) => {
        await handler(data.callerIdentity, data.payload)
        return 'ok'
      })
      return () => room.unregisterRpcMethod(REQUEST_METHOD)
    },
    async sendStill(destination, requestId, still) {
      const writer = await room.localParticipant.streamBytes({
        topic: STILL_TOPIC,
        name: 'card-still.jpg',
        mimeType: still.type,
        totalSize: still.size,
        destinationIdentities: [destination],
        attributes: { [REQUEST_ID_ATTRIBUTE]: requestId },
      })
      await writer.write(new Uint8Array(await still.arrayBuffer()))
      await writer.close()
    },
    handleStills(handler) {
      room.registerByteStreamHandler(STILL_TOPIC, (reader, { identity }) => {
        const requestId = reader.info.attributes?.[REQUEST_ID_ATTRIBUTE]
        if (!requestId) return
        const still = reader
          .readAll()
          .then(
            (chunks) =>
              new Blob(chunks as BlobPart[], { type: reader.info.mimeType }),
          )
        handler(identity, requestId, still)
      })
      return () => room.unregisterByteStreamHandler(STILL_TOPIC)
    },
  }
}
