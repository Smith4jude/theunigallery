import { createRoot } from 'react-dom/client'
import '@fontsource/montserrat/400.css'
import '@fontsource/montserrat/600.css'
import '@fontsource/montserrat/700.css'
import '@fontsource/montserrat/800.css'
import '@fontsource/montserrat/900.css'
import './index.css'
import App from './App.jsx'

document.addEventListener('touchstart', () => {}, { passive: true })

createRoot(document.getElementById('root')).render(<App />)
