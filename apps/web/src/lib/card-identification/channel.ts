/** Public Vercel Blob store that packages/mtg-image-db publishes releases to. */
export const DATASET_STORE_URL =
  'https://na5tsrppklbhqyyg.public.blob.vercel-storage.com'

export type DatasetChannel = 'latest-dev' | 'latest-prod'

export const datasetChannelUrl = (channel: DatasetChannel) =>
  `${DATASET_STORE_URL}/channels/${channel}.json`

/** Production reads latest-prod; dev and preview deployments read latest-dev. */
export function channelForEnvironment(
  vercelEnv: string | null,
  isProductionBuild: boolean,
): DatasetChannel {
  if (!isProductionBuild) return 'latest-dev'
  return vercelEnv === 'production' ? 'latest-prod' : 'latest-dev'
}
