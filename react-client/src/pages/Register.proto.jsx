// PROTOTYPE: Progressive Disclosure Register (Gen Z style)
// This file demonstrates the "progressive disclosure" concept.
// Copy ideas into your real Register.jsx when ready.

/*
  BEFORE (all fields at once):
  ---------------------------
  <form>
    <Display Name input />
    <Username input />
    <Phone input />
    <Email input />
    <Password input />
    <Age Consent checkbox />
    <Terms Acceptance checkbox />
    <Privacy Acceptance checkbox />
    <Create Account CTA />
  </form>

  AFTER (progressive disclosure):
  -----------------------------
  <form>
    {/* Section 1: "About You" */}
    <fieldset>
      <legend>About You</legend>
      <DisplayName input />
      <Username input />
      {/* Username availability check runs here, inline */}
    </fieldset>

    {/* Section 2: "Sign In Details" appears after Section 1 is valid */}
    <fieldset className="sign-in-details--visible">
      <legend>Sign In Details</legend>
      <Email input />
      <Password input />
    </fieldset>

    {/* Section 3: Consent appears after Section 2 is valid */}
    <fieldset className="consent--visible">
      <legend>Let us know your vibe</legend>
      <StudentToggle />
      <CreatorToggle />
      <AgeConsent checkbox />
      <TermsAcceptance checkbox />
      <PrivacyAcceptance checkbox />
    </fieldset>

    <CTACreatesAccount />
  </form>

  CSS hints (add to your CSS file):
  ------------------------------
  .section { transition: opacity 200ms ease; }
  .section--visible { opacity: 1; }
  .section--hidden { opacity: 0; pointer-events: none; }
  .input--available { border-color: #14f195; }
  .input--taken { animation: shake 0.4s; border-color: #ff5f56; }
*/

/* Export or require this in your real Register.jsx when you're ready. */
export default function RegisterProto() {
  return null // placeholder – swap in the markup above
}