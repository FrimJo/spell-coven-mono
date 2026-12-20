/* eslint-disable @typescript-eslint/no-non-null-assertion -- Hot typed-array loops whose indexes are in bounds by construction; checking each access would slow inference. */
/**
 * Port of packages/mtg-image-db/scripts/browser_pipeline.mjs preprocessImage,
 * which reproduces preprocessing.py (Pillow 10) bit for bit: RGB,
 * ImageEnhance.Contrast, contain in a black square, bicubic resize.
 * The parity test holds this port to the Python output.
 */

export interface Pixels {
  data: Uint8Array | Uint8ClampedArray
  width: number
  height: number
  /** 1 grey, 2 grey + alpha, 3 RGB, 4 RGBA (e.g. ImageData). */
  channels: number
}

export interface PreprocessOptions {
  targetSize: number
  contrast: number
}

function toRgb(image: Pixels): Uint8ClampedArray {
  if (image.channels === 3) return Uint8ClampedArray.from(image.data)
  const rgb = new Uint8ClampedArray(image.width * image.height * 3)
  for (let pixel = 0, source = 0; pixel < rgb.length; pixel += 3) {
    if (image.channels <= 2) {
      // Grey, or grey + alpha: Pillow copies grey to R, G and B and drops alpha.
      rgb[pixel] = rgb[pixel + 1] = rgb[pixel + 2] = image.data[source]!
    } else {
      // Pillow's RGBA -> RGB drops alpha without compositing.
      rgb[pixel] = image.data[source]!
      rgb[pixel + 1] = image.data[source + 1]!
      rgb[pixel + 2] = image.data[source + 2]!
    }
    source += image.channels
  }
  return rgb
}

/** ImageEnhance.Contrast: blend towards the mean of Pillow's "L" conversion. */
function enhanceContrast(
  rgb: Uint8ClampedArray,
  factor: number,
): Uint8ClampedArray {
  if (factor === 1) return rgb
  let sum = 0
  for (let i = 0; i < rgb.length; i += 3) {
    sum +=
      (rgb[i]! * 19595 + rgb[i + 1]! * 38470 + rgb[i + 2]! * 7471 + 0x8000) >>
      16
  }
  const mean = Math.trunc(sum / (rgb.length / 3) + 0.5)
  const out = new Uint8ClampedArray(rgb.length)
  for (let i = 0; i < rgb.length; i += 1) {
    const value = Math.fround(mean + Math.fround(factor) * (rgb[i]! - mean))
    out[i] = value <= 0 ? 0 : value >= 255 ? 255 : Math.trunc(value)
  }
  return out
}

function containInBlackSquare(
  rgb: Uint8ClampedArray,
  width: number,
  height: number,
) {
  const side = Math.max(width, height)
  const out = new Uint8ClampedArray(side * side * 3)
  const left = Math.floor((side - width) / 2)
  const top = Math.floor((side - height) / 2)
  for (let y = 0; y < height; y += 1) {
    out.set(
      rgb.subarray(y * width * 3, (y + 1) * width * 3),
      ((y + top) * side + left) * 3,
    )
  }
  return { data: out, side }
}

const PRECISION_BITS = 32 - 8 - 2

function bicubicFilter(x: number): number {
  const a = -0.5
  x = Math.abs(x)
  if (x < 1) return ((a + 2) * x - (a + 3)) * x * x + 1
  if (x < 2) return (((x - 5) * x + 8) * x - 4) * a
  return 0
}

interface Coefficients {
  bounds: Int32Array
  weights: Float64Array
  kernelSize: number
}

/** Pillow's precompute_coeffs + normalize_coeffs_8bpc for one axis. */
function resampleCoefficients(inSize: number, outSize: number): Coefficients {
  const scale = inSize / outSize
  const filterScale = Math.max(scale, 1)
  const support = 2 * filterScale
  const kernelSize = Math.ceil(support) * 2 + 1
  const bounds = new Int32Array(outSize * 2)
  const weights = new Float64Array(outSize * kernelSize)
  for (let xx = 0; xx < outSize; xx += 1) {
    const center = (xx + 0.5) * scale
    const inverseScale = 1 / filterScale
    const xmin = Math.max(Math.trunc(center - support + 0.5), 0)
    const xmax = Math.min(Math.trunc(center + support + 0.5), inSize) - xmin
    let total = 0
    const raw: number[] = []
    for (let x = 0; x < xmax; x += 1) {
      const weight = bicubicFilter((x + xmin - center + 0.5) * inverseScale)
      raw.push(weight)
      total += weight
    }
    for (let x = 0; x < xmax; x += 1) {
      const weight = total === 0 ? raw[x]! : raw[x]! / total
      const fixed = weight * (1 << PRECISION_BITS)
      weights[xx * kernelSize + x] = Math.trunc(
        weight < 0 ? fixed - 0.5 : fixed + 0.5,
      )
    }
    bounds[xx * 2] = xmin
    bounds[xx * 2 + 1] = xmax
  }
  return { bounds, weights, kernelSize }
}

function clip8(sum: number): number {
  const value = Math.floor(sum / 2 ** PRECISION_BITS)
  return value < 0 ? 0 : value > 255 ? 255 : value
}

function resampleHorizontal(
  input: Uint8ClampedArray,
  width: number,
  height: number,
  outWidth: number,
  { bounds, weights, kernelSize }: Coefficients,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(outWidth * height * 3)
  for (let y = 0; y < height; y += 1) {
    for (let xx = 0; xx < outWidth; xx += 1) {
      const xmin = bounds[xx * 2]!
      const xmax = bounds[xx * 2 + 1]!
      for (let channel = 0; channel < 3; channel += 1) {
        let sum = 1 << (PRECISION_BITS - 1)
        for (let x = 0; x < xmax; x += 1) {
          sum +=
            input[(y * width + x + xmin) * 3 + channel]! *
            weights[xx * kernelSize + x]!
        }
        out[(y * outWidth + xx) * 3 + channel] = clip8(sum)
      }
    }
  }
  return out
}

function resampleVertical(
  input: Uint8ClampedArray,
  width: number,
  outHeight: number,
  { bounds, weights, kernelSize }: Coefficients,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(width * outHeight * 3)
  for (let yy = 0; yy < outHeight; yy += 1) {
    const ymin = bounds[yy * 2]!
    const ymax = bounds[yy * 2 + 1]!
    for (let x = 0; x < width; x += 1) {
      for (let channel = 0; channel < 3; channel += 1) {
        let sum = 1 << (PRECISION_BITS - 1)
        for (let y = 0; y < ymax; y += 1) {
          sum +=
            input[((y + ymin) * width + x) * 3 + channel]! *
            weights[yy * kernelSize + y]!
        }
        out[(yy * width + x) * 3 + channel] = clip8(sum)
      }
    }
  }
  return out
}

/** Any image -> targetSize x targetSize RGB, matching preprocessing.preprocess_image. */
export function preprocessImage(
  image: Pixels,
  { targetSize, contrast }: PreprocessOptions,
): Pixels {
  const rgb = enhanceContrast(toRgb(image), contrast)
  const { data, side } = containInBlackSquare(rgb, image.width, image.height)
  if (side === targetSize)
    return { data, width: side, height: side, channels: 3 }
  const coefficients = resampleCoefficients(side, targetSize)
  const horizontal = resampleHorizontal(
    data,
    side,
    side,
    targetSize,
    coefficients,
  )
  const resized = resampleVertical(
    horizontal,
    targetSize,
    targetSize,
    coefficients,
  )
  return { data: resized, width: targetSize, height: targetSize, channels: 3 }
}
