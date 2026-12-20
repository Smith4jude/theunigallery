import { useEffect, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { useAuth } from '../context/useAuth.js'
import { requestJson } from '../lib/api.js'
import './Settings.css'

export default function TermsOfService() {
  const navigate = useNavigate()
  const location = useLocation()
  const { user } = useAuth()
  const [supportEmail, setSupportEmail] = useState('')

  // Return to wherever the reader came from (register, onboarding, settings,
  // acceptance prompt, or another legal page). Only fall back to a fixed page
  // when this document was opened directly with no in-app history.
  function goBack() {
    if (location.key !== 'default') {
      navigate(-1)
      return
    }
    navigate(user ? '/settings' : '/register', { replace: true })
  }

  useEffect(() => {
    let active = true
    requestJson('/api/public-config')
      .then((settings) => {
        if (!active) return
        const email = typeof settings?.supportEmail === 'string'
          ? settings.supportEmail.trim()
          : ''
        if (email.includes('@') && !email.includes('REPLACE_WITH_')) {
          setSupportEmail(email)
        }
      })
      .catch(() => {})
    return () => { active = false }
  }, [])

  return (
    <main className="settings-screen privacy-screen">
      <div className="settings-shell">
        <header className="settings-header">
          <button
            aria-label="Go back"
            className="settings-header__back settings-header__back--label"
            onClick={goBack}
            type="button"
          >
            {'‹ Back'}
          </button>
          <div>
            <p className="settings-header__eyebrow">THEUNIGALLERY</p>
            <h1>TERMS OF SERVICE</h1>
          </div>
        </header>

        <section className="settings-card terms-document" aria-label="Terms of Service">
          <p className="terms-document__draft">
            <em>Draft for review by a qualified Ghanaian lawyer. Not legal advice. Last updated: [date].</em>
          </p>

          <h2>1. About these terms</h2>
          <p>
            These terms are an agreement between you and [legal name of company or person] ("we", "us"),
            based in [city, Ghana], who run TheUniGallery. By creating an account or using the app you
            agree to them and to our <Link to="/privacy-policy">Privacy Policy</Link>. If you do not agree,
            do not use the app.
          </p>

          <h2>2. Who can use TheUniGallery</h2>
          <ul>
            <li>
              <p>You must be <strong>18 or older</strong>. You confirm this when you sign up. We rely on that confirmation and do not collect your date of birth. We close accounts we learn belong to anyone under 18.</p>
            </li>
            <li>
              <p>You must give accurate information, keep your login details private, and tell us if you think someone else has used your account.</p>
            </li>
            <li>
              <p>One person, one account. You may have a Personal profile and, if you choose, a Digital Creator profile linked to your account.</p>
            </li>
          </ul>

          <h2>3. What TheUniGallery is</h2>
          <p>
            TheUniGallery helps students find Digital Creators (such as photographers and videographers),
            see their work, and arrange bookings, and helps students find photos of themselves.{' '}
            <strong>We are a platform. We are not a party to a booking.</strong> A booking is an arrangement
            between the student and the Digital Creator. [Lawyer to confirm how this is worded, and who is
            responsible for the service, payment, cancellation and refunds.]
          </p>

          <h2>4. Your content</h2>
          <ul>
            <li>
              <p>You own the photos, videos, text and other content you post ("your content"), as long as you have the right to share it.</p>
            </li>
            <li>
              <p>You give us a licence to store, display, resize and deliver your content inside TheUniGallery so the app can work, for as long as it is on the app. [Lawyer to confirm the scope of the licence.]</p>
            </li>
            <li>
              <p><strong>Digital Creators:</strong> you are responsible for having the permission of the people in your photos. Do not upload a person's photo to your gallery or portfolio if they have not agreed or would not reasonably expect it.</p>
            </li>
            <li>
              <p>If you delete your content or your account, we remove it from the app, subject to our backup and legal retention periods in the <Link to="/privacy-policy">Privacy Policy</Link>.</p>
            </li>
          </ul>

          <h2>5. Rules for everyone</h2>
          <p>You must not:</p>
          <ul>
            <li><p>post content that is illegal, sexually explicit, violent, hateful, threatening, or that targets or harasses anyone;</p></li>
            <li><p>post photos of other people in a way that exposes, humiliates or endangers them, or share anyone's private information;</p></li>
            <li><p>impersonate another person or pretend to be a Digital Creator you are not;</p></li>
            <li><p>upload content you do not have the right to share, or that breaks someone's copyright;</p></li>
            <li><p>use the app for spam, scams, fake bookings or to take payments outside the rules of the app;</p></li>
            <li><p>try to find where people are, scrape data, or work around the app's privacy and safety limits;</p></li>
            <li><p>try to break, overload or gain unauthorised access to the app, or use bots;</p></li>
            <li><p>use the face matching feature to look for anyone other than yourself.</p></li>
          </ul>

          <h2>6. Location and safety</h2>
          <ul>
            <li>
              <p>Sharing your location is your choice and is off by default. Other people only see how far away you are in bands (for example within 100 m), never your exact position. See the <Link to="/privacy-policy">Privacy Policy</Link>.</p>
            </li>
            <li>
              <p>Students are shown on the Map only to accepted friends who chose Friends mode. Unfriending or blocking someone removes you from their map at once.</p>
            </li>
            <li>
              <p><strong>Meeting someone in person carries risk.</strong> Meet in public places where you can, tell a friend, and trust your judgement. We do not run background checks on users. [Lawyer to confirm the safety wording.]</p>
            </li>
            <li>
              <p>If you feel unsafe, use block and report, and contact the police where needed.</p>
            </li>
          </ul>

          <h2>7. Bookings</h2>
          <ul>
            <li>
              <p>Digital Creators set their own price within approved category bounds and decide whether to accept requests. Approved hourly ranges are: Photographer GH₵50–GH₵2,000; Videographer GH₵100–GH₵3,000; Event GH₵150–GH₵5,000; Portrait GH₵50–GH₵1,500; Landscape GH₵75–GH₵2,500. A booking request is not confirmed until the Digital Creator accepts it.</p>
            </li>
            <li>
              <p>In-app escrow and payments are currently off for launch. If you pay a Digital Creator, you arrange and complete payment directly with them outside the app. If TheUniGallery later takes in-app payments, we will add payment, fee, cancellation and refund terms before enabling them.</p>
            </li>
            <li>
              <p>Be honest and on time. Cancel as early as you can. Repeated no-shows or cancellations may lead to restrictions on your account.</p>
            </li>
            <li>
              <p>We are not responsible for the quality of a creator's work, for no-shows, or for disputes between users. We may, at our choice, try to help.</p>
            </li>
          </ul>

          <h2>8. Visual Match ("Find My Photos / Items")</h2>
          <ul>
            <li>
              <p>It is off by default and used only if you agree. You may use it only with your <strong>own</strong> photo or a photo you have permission to use.</p>
            </li>
            <li>
              <p>How your data is used, who processes it and how to delete it are in the <Link to="/privacy-policy">Privacy Policy</Link>. You can turn it off and delete your reference image in Settings at any time.</p>
            </li>
            <li>
              <p>Matching is automatic and <strong>may be wrong</strong>. Per upload, up to 25 opted-in clients are checked for a match. Do not rely on it as proof of anything.</p>
            </li>
          </ul>

          <h2>9. Reports, blocks and enforcement</h2>
          <ul>
            <li>
              <p>You can report posts, comments, messages and profiles, and block other users.</p>
            </li>
            <li>
              <p>We may remove content, warn you, restrict features, or suspend or close your account if you break these terms, put others at risk, or if the law requires it. Where we can, we will tell you why and how to respond. [Lawyer to confirm an appeal or complaint process.]</p>
            </li>
            <li>
              <p>Administrators can read messages only when they have been reported (a review can include the messages just before and after the reported one), and each such access is recorded, as described in the <Link to="/privacy-policy">Privacy Policy</Link>.</p>
            </li>
          </ul>

          <h2>10. Ending your account</h2>
          <p>
            You can delete your account in Settings at any time. Some things cannot be deleted straight away,
            for example accepted bookings that have not taken place yet, and reports kept for safety, which
            stay as the Privacy Policy describes even after deletion. Messages you sent are removed for the
            people who received them too. We may suspend or end your account as described in section 9.
          </p>

          <h2>11. Our responsibility</h2>
          <p>
            We work to keep TheUniGallery running, but we provide it "as is" and cannot promise it will always
            be available or free of errors. To the extent the law allows, we are not responsible for what users
            post, for what happens between users (including in person), or for losses we could not reasonably
            have predicted. Nothing in these terms limits anything the law does not allow us to limit. [Lawyer
            to review this whole section.]
          </p>

          <h2>12. Intellectual property</h2>
          <p>
            The TheUniGallery name, logo, design and software belong to us or our licensors. You may not copy
            or reuse them without our permission.
          </p>

          <h2>13. Changes</h2>
          <p>
            We may update these terms. If a change matters, we will tell you in the app before it starts. You
            will be asked to accept the new terms in the app. If you do not agree, you can delete your
            account.
          </p>

          <h2>14. Law and disputes</h2>
          <p>
            These terms are governed by the laws of Ghana. [Lawyer to confirm the courts or dispute process, and
            any consumer protections that must be mentioned.]
          </p>

          <h2>15. Contact</h2>
          <p>
            [Company name], [address],{' '}
            {supportEmail ? (
              <a href={`mailto:${supportEmail}`}>{supportEmail}</a>
            ) : (
              '[support email]'
            )}.
          </p>
        </section>
      </div>
    </main>
  )
}
