import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  FiArrowLeft, FiArrowRight, FiCheck, FiCheckCircle, FiCopy, FiInfo,
  FiMail, FiMessageSquare, FiShield, FiSmartphone, FiX,
} from "react-icons/fi";
import {
  disconnectSmsForwarding,
  getSmsForwardingStatus,
  setupSmsForwarding,
  verifySmsForwarding,
} from "../../services/smsForwardingApi";
import "../../styles/smsForwarding.css";

const STEPS = ["Introduction", "Method", "Instructions", "Verify", "Connected"];

const FEATURES = [
  "Detect recurring bank transactions",
  "Identify merchants and payment amounts",
  "Discover potential subscriptions",
  "Reduce missed recurring payments",
];

export default function SmsForwardingWizard({ isOpen, onClose, onChanged }) {
  const [step, setStep] = useState(0);
  const [method, setMethod] = useState("");
  const [status, setStatus] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [copied, setCopied] = useState(false);
  const [toastMessage, setToastMessage] = useState("");
  const [verificationState, setVerificationState] = useState("waiting_for_message");
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);

  useEffect(() => {
    if (!isOpen) return undefined;
    let active = true;
    setError("");
    getSmsForwardingStatus()
      .then((result) => {
        if (!active) return;
        setStatus(result);
        setVerificationState(result.status === "connected" ? "verification_successful" : "waiting_for_message");
        if (result.forwarding_method) setMethod(result.forwarding_method);
        setStep(result.status === "connected" ? 4 : result.status === "setup_in_progress" ? 3 : 0);
      })
      .catch((loadError) => { if (active) setError(loadError.message); });
    return () => { active = false; };
  }, [isOpen]);

  if (!isOpen) return null;

  async function beginSetup() {
    setLoading(true);
    setError("");
    try {
      const nextStatus = await setupSmsForwarding(method);
      setStatus(nextStatus);
      setStep(2);
      onChanged?.(nextStatus);
    } catch (setupError) {
      setError(setupError.message);
    } finally {
      setLoading(false);
    }
  }

  async function checkConnection() {
    setLoading(true);
    setError("");
    setNotice("");
    setVerificationState("waiting_for_message");
    try {
      const nextStatus = await verifySmsForwarding();
      setStatus(nextStatus);
      if (nextStatus.verification_result === "verified") {
        setVerificationState("message_received");
        setNotice("A forwarded transaction message was received and validated.");
        await new Promise((resolve) => window.setTimeout(resolve, 550));
        setVerificationState("verification_successful");
        setStep(4);
        onChanged?.(nextStatus);
      } else {
        setVerificationState("waiting_for_message");
        setNotice(nextStatus.message || "Waiting for a forwarded transaction message.");
      }
    } catch (verifyError) {
      setVerificationState("verification_failed");
      setError(verifyError.message);
    } finally {
      setLoading(false);
    }
  }

  async function copyAddress() {
    if (!status?.forwarding_email) return;
    try {
      await navigator.clipboard.writeText(status.forwarding_email);
      setCopied(true);
      setToastMessage("Forwarding destination copied");
      window.setTimeout(() => setToastMessage(""), 2400);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setError("Clipboard access is unavailable. Select and copy the email address instead.");
    }
  }

  async function disconnect() {
    setLoading(true);
    setError("");
    try {
      await disconnectSmsForwarding();
      const nextStatus = await getSmsForwardingStatus();
      setStatus(nextStatus);
      setConfirmDisconnect(false);
      setMethod("");
      setStep(0);
      onChanged?.(nextStatus);
    } catch (disconnectError) {
      setError(disconnectError.message);
    } finally {
      setLoading(false);
    }
  }

  const close = () => {
    setConfirmDisconnect(false);
    onClose?.();
  };

  const subjectTagRequired = Boolean(status?.subject_tag_required);
  const verificationLabel = {
    waiting_for_message: "Waiting for message",
    message_received: "Message received",
    verification_successful: "Verification successful",
    verification_failed: "Verification failed",
  }[verificationState];

  return (
    <div className="sms-wizard-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}>
      <section className="sms-wizard" role="dialog" aria-modal="true" aria-labelledby="sms-wizard-title">
        <button type="button" className="sms-wizard-close" onClick={close} aria-label="Close SMS setup"><FiX /></button>
        <div className="sms-wizard-progress" aria-label={`Step ${step + 1} of ${STEPS.length}`}>
          <div className="sms-wizard-progress-track"><span style={{ width: `${((step + 1) / STEPS.length) * 100}%` }} /></div>
          <div className="sms-wizard-step-labels">{STEPS.map((label, index) => <span key={label} className={index <= step ? "is-current" : ""}>{label}</span>)}</div>
        </div>

        {error && <p className="sms-wizard-alert is-error" role="alert">{error}</p>}

        {step === 0 && <div className="sms-wizard-content">
          <div className="sms-wizard-heading-icon"><FiMessageSquare /></div>
          <p className="sms-wizard-eyebrow">SMS FORWARDING SETUP</p>
          <h2 id="sms-wizard-title">Connect your SMS</h2>
          <p className="sms-wizard-lead">Identify recurring payments from transaction messages you choose to forward.</p>
          <div className="sms-wizard-notice"><FiInfo /><p><strong>Phone access limitation</strong><br />SubSense AI cannot read your phone’s SMS inbox. Forwarding must be configured by you through a compatible service and your connected Gmail account.</p></div>
          <div className="sms-wizard-feature-grid">{FEATURES.map((feature) => <div key={feature}><FiCheckCircle />{feature}</div>)}</div>
          <div className="sms-wizard-privacy"><FiShield /><span>Forward transaction messages only. Never forward OTPs, passwords, PINs, or personal messages. Forwarded message authenticity cannot be independently verified.</span></div>
          <footer className="sms-wizard-actions"><button type="button" className="sms-wizard-secondary" onClick={close}>Cancel</button><button type="button" className="sms-wizard-primary" onClick={() => setStep(1)}>Get Started <FiArrowRight /></button></footer>
        </div>}

        {step === 1 && <div className="sms-wizard-content">
          <p className="sms-wizard-eyebrow">STEP 2 OF 5</p>
          <h2 id="sms-wizard-title">Choose a forwarding method</h2>
          <p className="sms-wizard-lead">Forward selected transaction messages to the Gmail account connected to SubSense AI.</p>
          {!status?.gmail_connected && <div className="sms-wizard-alert is-info"><FiInfo /><span>Connect Gmail first. Forwarded messages are checked through Gmail read-only access; SubSense AI does not provide a separate forwarding mailbox.</span><Link to="/connect-gmail" onClick={close}>Connect Gmail</Link></div>}
          <div className="sms-wizard-methods">
            <button type="button" className={`sms-wizard-method ${method === "automatic_email" ? "is-selected" : ""}`} onClick={() => setMethod("automatic_email")}>
              <FiSmartphone /><span><strong>Automatic forwarding</strong><small>Use a compatible phone or forwarding service configured to send transaction SMS to your connected Gmail. Availability depends on the device and service.</small></span>{method === "automatic_email" && <FiCheck className="sms-method-check" />}
            </button>
            <button type="button" className={`sms-wizard-method ${method === "manual_email" ? "is-selected" : ""}`} onClick={() => setMethod("manual_email")}>
              <FiMail /><span><strong>Manual SMS forwarding</strong><small>Forward selected transaction messages to your connected Gmail. Subject requirements depend on the active Gmail verification flow and your forwarding service.</small></span>{method === "manual_email" && <FiCheck className="sms-method-check" />}
            </button>
          </div>
          <details className="sms-wizard-guide"><summary>How to configure forwarding</summary><p>Use your phone or forwarding service instructions. Select transaction messages only and set the destination to the connected Gmail address. Settings vary by device and provider; SubSense AI cannot change them for you.</p></details>
          <footer className="sms-wizard-actions"><button type="button" className="sms-wizard-secondary" onClick={() => setStep(0)}><FiArrowLeft /> Back</button><button type="button" className="sms-wizard-primary" disabled={!method || !status?.gmail_connected || loading} onClick={beginSetup}>{loading ? "Saving…" : "Continue"} <FiArrowRight /></button></footer>
        </div>}


        {step === 2 && <div className="sms-wizard-content">
          <p className="sms-wizard-eyebrow">STEP 3 OF 5</p>
          <h2 id="sms-wizard-title">Set up message forwarding</h2>
          <p className="sms-wizard-lead">Set up forwarding outside SubSense AI using your phone's supported configuration or a compatible forwarding service. SubSense AI cannot access your phone's SMS inbox or enable forwarding for you.</p>
          <div className="sms-wizard-email"><div><span>Forwarding destination</span><strong>{status?.forwarding_email || "Connect Gmail to load your forwarding destination"}</strong></div><button type="button" className="sms-wizard-copy" onClick={copyAddress} disabled={!status?.forwarding_email}>{copied ? <FiCheck /> : <FiCopy />}{copied ? "Copied" : "Copy email"}</button></div>
          <ol className="sms-wizard-instructions">
            <li><span>1</span><p>Open a phone configuration or forwarding service that supports your device. Follow its setup instructions.</p></li>
            <li><span>2</span><p>Select bank or payment transaction messages only. Never forward OTPs, passwords, or PINs.</p></li>
            <li><span>3</span><p>Set the destination to the connected Gmail address above. SubSense AI does not enable forwarding on your phone.</p></li>
            {subjectTagRequired && <li><span>4</span><p>The connected Gmail verifier currently requires <b>{status.verification_subject_tag}</b> in the email subject. Some forwarding services do not support custom subjects; use a compatible option or forward manually.</p></li>}
            <li><span>{subjectTagRequired ? "5" : "4"}</span><p>Forward one real transaction message, then return here to verify it.</p></li>
          </ol>
          {subjectTagRequired && <div className="sms-wizard-notice"><FiInfo /><p>The active Gmail verification flow checks for this subject tag. A service that cannot set or preserve it will not be recognized.</p></div>}
          <div className="sms-wizard-example">
            <div className="sms-wizard-example-heading"><FiMail /><strong>Example forwarded email</strong></div>
            <p><span>Subject</span><strong>{status?.verification_subject_tag || "SubSense SMS"}</strong></p>
            <p><span>Body</span><strong>INR 649.00 debited from Bank A/c XX1234 at Example Streaming. Ref 123456789.</strong></p>
            <small>Illustrative example only; this is not an actual transaction.</small>
          </div>
          <div className={"sms-wizard-verification-state is-" + verificationState} role="status"><span className="sms-wizard-status-dot" /><strong>{verificationLabel}</strong></div>
          {notice && <p className="sms-wizard-alert is-info" role="status">{notice}</p>}
          <footer className="sms-wizard-actions"><button type="button" className="sms-wizard-secondary" onClick={() => setStep(1)}><FiArrowLeft /> Back</button><button type="button" className="sms-wizard-primary" disabled={loading || !status?.forwarding_email} onClick={checkConnection}>{loading ? "Checking Gmail..." : "Verify Connection"}<FiArrowRight /></button></footer>
        </div>}

        {step === 3 && <div className="sms-wizard-content">
          <p className="sms-wizard-eyebrow">STEP 4 OF 5</p>
          <h2 id="sms-wizard-title">Verify connection</h2>
          <p className="sms-wizard-lead">SubSense AI checks your connected Gmail inbox for an eligible forwarded transaction message. This check does not read your phone's SMS inbox.</p>
          <div className={"sms-wizard-status-card is-" + verificationState}><span className={"sms-wizard-status-dot " + (verificationState === "verification_successful" ? "is-connected" : verificationState === "verification_failed" ? "is-failed" : "")} /><div><strong>{verificationLabel}</strong><small>{status?.forwarding_email || "No forwarding destination"}</small></div></div>
          {notice && <p className="sms-wizard-alert is-info" role="status">{notice}</p>}
          <p className="sms-wizard-smallprint">A button click alone never marks this integration connected. A real forwarded transaction message must arrive in Gmail and pass the SMS transaction parser. Review imported transactions in Payments.</p>
          <footer className="sms-wizard-actions"><button type="button" className="sms-wizard-secondary" onClick={() => setStep(2)}><FiArrowLeft /> Back</button><button type="button" className="sms-wizard-primary" disabled={loading || !status?.forwarding_email} onClick={checkConnection}>{loading ? "Checking Gmail..." : "Verify Connection"}</button></footer>
        </div>}
        {step === 4 && <div className="sms-wizard-content sms-wizard-success">
          <div className="sms-wizard-success-icon"><FiCheckCircle /></div>
          <p className="sms-wizard-eyebrow">STEP 5 OF 5</p>
          <h2 id="sms-wizard-title">Verification successful</h2>
          <p className="sms-wizard-lead">A transaction message was received and processed through your connected Gmail inbox.</p>
          <div className="sms-wizard-stats"><div><span>Connection status</span><strong>Connected</strong></div><div><span>Forwarding method</span><strong>{status?.forwarding_method === "automatic_email" ? "Automatic email" : "Manual email"}</strong></div><div><span>Messages processed</span><strong>{status?.processed_count || 0}</strong></div><div><span>Subscriptions detected</span><strong>{status?.subscription_count || 0}</strong></div><div><span>Connected on</span><strong>{status?.verified_at ? new Date(status.verified_at).toLocaleDateString() : "Verified"}</strong></div></div>
          <div className="sms-wizard-actions sms-wizard-success-actions"><Link className="sms-wizard-primary" to="/dashboard" onClick={close}>Go to Dashboard</Link><Link className="sms-wizard-secondary" to="/subscriptions" onClick={close}>View Detected Subscriptions</Link></div>
          <button type="button" className="sms-wizard-disconnect-link" onClick={() => setConfirmDisconnect(true)}>Manage SMS integration</button>
          {confirmDisconnect && <div className="sms-wizard-confirm"><strong>Disconnect SMS forwarding?</strong><p>New forwarded messages will stop being checked after disconnect. Existing payments and subscriptions will be kept. Turn off forwarding in your phone or service separately.</p><div><button type="button" className="sms-wizard-secondary" disabled={loading} onClick={() => setConfirmDisconnect(false)}>Keep connected</button><button type="button" className="sms-wizard-danger" disabled={loading} onClick={disconnect}>{loading ? "Disconnecting…" : "Disconnect"}</button></div></div>}
        </div>}
      </section>
      {toastMessage && <div className="sms-wizard-toast" role="status" aria-live="polite"><FiCheckCircle />{toastMessage}</div>}
    </div>
  );
}
