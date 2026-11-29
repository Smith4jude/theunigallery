export default function Brand({ compact = false }) {
  return (
    <div className={compact ? 'brand brand--compact' : 'brand'} aria-label="TheUniGallery">
      THEUNIGALLERY
    </div>
  )
}
