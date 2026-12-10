import photographerPage from '../../photographer.html?raw'
import LegacyDashboard from './LegacyDashboard.jsx'
import { compressPhotographerPhoto } from './photographerImageCompression.js'

function installPhotoCompressionBridge() {
  const originalCompressor = window.compressPhotographerPhoto
  window.compressPhotographerPhoto = compressPhotographerPhoto
  return () => {
    if (originalCompressor === undefined) {
      delete window.compressPhotographerPhoto
    } else {
      window.compressPhotographerPhoto = originalCompressor
    }
  }
}

function PhotographerDashboard() {
  return (
    <LegacyDashboard
      page="Photographer"
      source={photographerPage}
      bodyClassName="photographer-page"
      title="TheUniGallery — Photographer"
      onBeforeScripts={installPhotoCompressionBridge}
    />
  )
}

export default PhotographerDashboard
