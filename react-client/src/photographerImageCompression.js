async function loadPhotoImage(file) {
  if (typeof createImageBitmap === 'function') {
    return createImageBitmap(file)
  }

  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file)
    const image = new Image()
    image.onload = () => {
      URL.revokeObjectURL(objectUrl)
      resolve(image)
    }
    image.onerror = () => {
      URL.revokeObjectURL(objectUrl)
      reject(new Error('Could not decode the selected photo.'))
    }
    image.src = objectUrl
  })
}

function encodeJpeg(image, maxDimension, quality) {
  const sourceWidth = image.videoWidth || image.width
  const sourceHeight = image.videoHeight || image.height
  if (!sourceWidth || !sourceHeight) {
    throw new Error('The selected photo has invalid dimensions.')
  }

  const scale = Math.min(1, maxDimension / Math.max(sourceWidth, sourceHeight))
  const width = Math.max(1, Math.round(sourceWidth * scale))
  const height = Math.max(1, Math.round(sourceHeight * scale))
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Could not prepare the photo for upload.')
  context.imageSmoothingQuality = 'high'
  context.drawImage(image, 0, 0, width, height)
  const compressed = canvas.toDataURL('image/jpeg', quality)
  if (!compressed.startsWith('data:image/jpeg;base64,')) {
    throw new Error('Could not encode the photo as JPEG.')
  }
  return compressed
}

export async function compressPhotographerPhoto(file) {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
    throw new Error('Choose a JPEG, PNG, or WebP photo.')
  }

  const image = await loadPhotoImage(file)
  try {
    return encodeJpeg(image, 1920, 0.8)
  } finally {
    if (typeof image.close === 'function') image.close()
  }
}

export async function compressPostPhoto(file) {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
    throw new Error('Unsupported photo type. Choose a JPG, PNG, or WebP photo.')
  }
  if (file.size > 10 * 1024 * 1024) {
    throw new Error('Photo is too large. Choose a photo no larger than 10 MB.')
  }

  const image = await loadPhotoImage(file)
  try {
    return encodeJpeg(image, 1600, 0.85)
  } finally {
    if (typeof image.close === 'function') image.close()
  }
}

export function capturePostPhoto(video) {
  return encodeJpeg(video, 1600, 0.85)
}
