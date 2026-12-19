# TheUniGallery UI

TheUniGallery keeps its existing campus photo-network features and backend while adopting the provided CampusLens app as its visual reference. Use a charcoal canvas, restrained orange glow, white surfaces and controls, and orange selected states to make discovery and creation feel immediate on mobile. On desktop, contain the signed-in app in a centered 414px shell; on phones, use the full viewport.

- **Client discovery:** Open on a dark campus grid map with 50 m / 100 m / 200 m radar rings, nearby filters, clickable Creator and opted-in Student pins, and a selected-person sheet with Book or Chat actions. Student visibility is opt-in and off by default.
- **Discover:** Use a searchable vertical post feed with All / Presets / Polls and All Posts / Creators / Students filters. Apply the five supported photo presets on-card, show poll percentages, and open comments in a bottom sheet. Empty feeds use “No posts yet. Be the first to share!”
- **Creation:** Open Create as a slide-up sheet with photo-and-preset and single-choice poll tabs. Photo posts require a user-uploaded image; do not seed sample posts or studio photos.
- **Profiles and chat:** Keep identity switching and conversation filters within the app shell. Reuse initials avatars with an orange background when profile photos are absent.
- **Authentication:** Retain the existing decorative sign-in illustration; do not replace it with sample imagery.
- **Messaging:** Keep conversations in an inbox rail beside the active thread on wide screens; on phones, show the list and thread as separate views with a clear back action. Make message history the main surface, distinguish sent and received bubbles, and anchor a compact composer below the scrollable thread. Shared photos display cleanly and can be downloaded by conversation participants.
- **Gallery:** Use a responsive image grid with original, unblurred photos. Personal identities can browse Creator portfolios; an active Creator identity can view its own portfolio. The server enforces these access rules, and chat attachments remain limited to conversation participants.
- **Visual system:** Use `#0E0E10` as the app canvas, `#FF6B00` for primary emphasis and selected navigation, charcoal surfaces for panels, and white pill controls for high-priority actions. Keep body text white, supporting text muted, and orange glow limited to the lower canvas.
- **Navigation:** Use a fixed, safe-area-aware white pill bar with labeled Map, Discover, Chat, and Profile tabs and a centered orange Create action. Keep tab selection persistent, maintain at least 48px interactive targets, and provide visible keyboard focus. Route the legacy `/first-post` entry to `/home` so creation consistently opens as a sheet.
- **Screen layout:** Treat Map, Discover, Chat, Profile, authentication, settings, and creator setup as parts of the same visual system. Use full-height content areas above the bottom bar on signed-in screens; keep existing routes, forms, and role-specific actions.
- **Creator profile:** Use dark raised surfaces, orange selected states, and white secondary controls for personal profile, Creator setup, profile switching, and active Creator controls. Keep the Creator form scrollable and use visible focus styles.
- **Map and studio actions:** Preserve location consent, nearby discovery, labeled map controls, the map-anchored creator sheet, and a thumb-reachable create action.
- **Feedback and color:** Use orange for primary emphasis, green for success states, and red for destructive/offline actions. Show progress inside the action being performed and respect reduced-motion preferences.
- **Gallery paywall:** Creator photos are blurred (20px) behind an "Unlock (Demo)" button. 
  Creators set hourly prices per category (GH₵50–GH₵2,000 for Photographer, etc.). 
  Payments are demo-only (marked server-side, no real processor). 
  Unlocked photos remain clear for that client permanently. 
  Student posts and paired photos stay free. 
  See `/unlock-photo` API for demo unlock flow.
- **Accessibility and states:** Preserve labels, live status announcements, keyboard access, reduced-motion support, loading/error/empty states, and existing server-side authorization.

The client inbox uses the existing message store and adds a conversation summary response for authenticated clients. Uploads and booking/profile authorization remain server-enforced.
