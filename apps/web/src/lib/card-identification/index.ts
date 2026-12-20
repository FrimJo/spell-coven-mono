/**
 * Card identification: match a card crop against the card-image dataset.
 * See GLOSSARY.md (Card identification, Card crop, Dataset release, Channel).
 */
import type { CardCrop } from './identifier'
import { createCardIdentifier } from './identifier'

export {
  CANDIDATE_COUNT,
  NOT_SURE_SCORE_THRESHOLD,
  type CardCandidate,
  type CardCrop,
  type CardIdentification,
  type CardIdentifierStatus,
} from './identifier'

/** The app's identifier; its worker starts on the first identifyCard call. */
export const cardIdentifier = createCardIdentifier({
  createWorker: () =>
    new Worker(new URL('./worker.ts', import.meta.url), {
      type: 'module',
      name: 'card-identification',
    }),
})

export const identifyCard = (crop: CardCrop) =>
  cardIdentifier.identifyCard(crop)
