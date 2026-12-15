import LegalPage from "./LegalPage";

const ItemList = ({ children }) => <ul className="legal-list">{children}</ul>;

const sections = [
  {
    id: "acceptance",
    heading: "Acceptance of Terms",
    content: (
      <p>
        By creating an account, connecting Gmail, or otherwise using SubSense
        AI, you agree to these Terms of Service. If you do not agree to these
        Terms, please do not use the service.
      </p>
    ),
  },
  {
    id: "about",
    heading: "About SubSense AI",
    content: (
      <>
        <p>
          SubSense AI is a subscription and payment-analysis application. It
          helps users identify recurring payments, organize subscriptions,
          understand spending patterns, identify potential subscription leaks,
          and receive automated insights.
        </p>
        <p>
          The service provides informational analysis only. It is not a bank,
          payment processor, financial adviser, investment adviser, tax adviser,
          or legal adviser.
        </p>
      </>
    ),
  },
  {
    id: "eligibility",
    heading: "Eligibility",
    content: (
      <p>
        You must meet the minimum age requirements that apply where you live
        and have the legal capacity to enter into these Terms. You must provide
        accurate, current account information and keep it reasonably up to
        date.
      </p>
    ),
  },
  {
    id: "accounts",
    heading: "User Accounts",
    content: (
      <>
        <p>
          You may register with an email address and password or use Google
          Sign-In where available. You are responsible for safeguarding your
          account credentials and for activity performed through your account.
        </p>
        <p>
          Please notify us promptly if you believe your account has been
          accessed without authorization. Do not share your account or use
          another person’s account without permission.
        </p>
      </>
    ),
  },
  {
    id: "gmail",
    heading: "Gmail Connection and Authorization",
    content: (
      <>
        <p>
          Connecting Gmail is optional. If you choose to connect it, you
          voluntarily authorize access through Google’s authorization flow.
          SubSense AI requests the <strong>gmail.readonly</strong> permission
          and does not ask for, receive, or store your Gmail password.
        </p>
        <p>
          This access is used to identify relevant payment and subscription
          information in Gmail messages. SubSense AI does not intentionally
          modify, send, or delete Gmail messages. You can disconnect Gmail from
          Settings at any time; disconnecting stops future Gmail
          synchronization, while previously detected payment records remain
          unless you delete them separately.
        </p>
      </>
    ),
  },
  {
    id: "detection",
    heading: "Payment and Subscription Detection",
    content: (
      <>
        <p>
          SubSense AI automatically processes relevant email information to
          identify payment and subscription records. Automated detection can be
          incomplete or inaccurate.
        </p>
        <ItemList>
          <li>
            Merchant identification, amounts, billing cycles, and renewal dates
            may be incorrect.
          </li>
          <li>
            Payments may be missed, duplicated, or incorrectly marked as
            subscriptions.
          </li>
          <li>Some results may be false positives.</li>
        </ItemList>
        <p>
          SubSense AI does not guarantee that every payment or subscription will
          be detected correctly. Verify important financial information
          independently.
        </p>
      </>
    ),
  },
  {
    id: "analytics",
    heading: "Analytics and Leak Score",
    content: (
      <p>
        Spending analytics, recurring-cost calculations, forecasts, leak
        scores, and savings estimates are based on information available to the
        application. They are estimates, not guaranteed financial outcomes, and
        should be reviewed before you make financial decisions.
      </p>
    ),
  },
  {
    id: "ai",
    heading: "AI Insights",
    content: (
      <p>
        SubSense AI may use automated or AI-style insights to explain spending
        patterns and suggest actions. Such content can contain errors and is
        provided for informational purposes only. It is not financial,
        investment, tax, or legal advice, and it does not guarantee savings.
        Independently verify important decisions.
      </p>
    ),
  },
  {
    id: "responsibilities",
    heading: "User Responsibilities",
    content: (
      <>
        <p>You must not:</p>
        <ItemList>
          <li>
            Access another user’s account or connect a Gmail account without
            authorization.
          </li>
          <li>
            Attempt unauthorized access to the application or interfere with its
            infrastructure.
          </li>
          <li>
            Distribute malicious code, abuse APIs, or reverse engineer the
            service where prohibited.
          </li>
          <li>Use the service for unlawful activities.</li>
        </ItemList>
      </>
    ),
  },
  {
    id: "third-parties",
    heading: "Third-Party Services",
    content: (
      <p>
        SubSense AI relies on third-party services, including Google/Gmail and
        potentially hosting, database, analytics, email, or AI providers. Those
        services may have their own terms and privacy policies. We are not
        responsible for independent third-party policies, availability, or
        outages.
      </p>
    ),
  },
  {
    id: "deletion",
    heading: "Data Export and Deletion",
    content: (
      <dl className="legal-definition-list">
        <div>
          <dt>Disconnect Gmail</dt>
          <dd>
            Removes or disables the stored Gmail connection and stops future
            synchronization. It does not automatically delete previously detected
            payment records.
          </dd>
        </div>
        <div>
          <dt>Delete scanned data</dt>
          <dd>Removes stored payment records from SubSense AI.</dd>
        </div>
        <div>
          <dt>Delete account</dt>
          <dd>
            Permanently deletes your account and associated data according to
            the application’s deletion process.
          </dd>
        </div>
      </dl>
    ),
  },
  {
    id: "availability",
    heading: "Service Availability",
    content: (
      <p>
        The service may occasionally be unavailable. Gmail API availability,
        third-party outages, maintenance, and changes to features can affect
        functionality or temporarily interrupt access.
      </p>
    ),
  },
  {
    id: "intellectual-property",
    heading: "Intellectual Property",
    content: (
      <p>
        SubSense AI’s software, branding, logo, user-interface design, content,
        and visual assets are owned or licensed by the service owner. You retain
        ownership of information you provide, subject to the limited rights
        needed to operate, secure, and improve the service.
      </p>
    ),
  },
  {
    id: "disclaimer",
    heading: "Disclaimer",
    content: (
      <p>
        To the extent permitted by applicable law, SubSense AI is provided on
        an “as is” and “as available” basis. We do not promise perfect
        detection accuracy, uninterrupted availability, or guaranteed savings.
      </p>
    ),
  },
  {
    id: "liability",
    heading: "Limitation of Liability",
    content: (
      <p>
        To the extent permitted by applicable law, SubSense AI and its service
        owner will not be liable for losses arising from incorrect payment
        detection, missed subscriptions, incorrect renewal information,
        inaccurate automated recommendations, estimated savings, Gmail API
        limitations, third-party outages, or service interruptions. Nothing in
        these Terms limits liability where it cannot lawfully be limited.
      </p>
    ),
  },
  {
    id: "termination",
    heading: "Account Termination",
    content: (
      <p>
        You may delete your account using Settings. We may suspend or terminate
        accounts for abuse, security violations, or violations of these Terms,
        subject to applicable law.
      </p>
    ),
  },
  {
    id: "changes",
    heading: "Changes to Terms",
    content: (
      <p>
        We may update these Terms from time to time. The latest version will show
        its “Last updated” date. Where appropriate, we will communicate material
        changes through the service or another reasonable method.
      </p>
    ),
  },
  {
    id: "contact",
    heading: "Contact",
    content: (
      <p>
        For questions about these Terms, contact{" "}
        <a href="mailto:support@yourdomain.com">support@yourdomain.com</a>.
      </p>
    ),
  },
];

export default function Terms() {
  return (
    <LegalPage
      title="Terms of Service"
      subtitle="Terms and conditions for using SubSense AI"
      sections={sections}
    />
  );
}
