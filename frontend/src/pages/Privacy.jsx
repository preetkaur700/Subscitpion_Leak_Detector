import LegalPage from "./LegalPage";

const ItemList = ({ children }) => <ul className="legal-list">{children}</ul>;
const Subheading = ({ children }) => (
  <h3 className="legal-subheading">{children}</h3>
);

const sections = [
  {
    id: "introduction",
    heading: "Introduction",
    content: (
      <p>
        This Privacy Policy explains what information SubSense AI collects, how
        it is used and stored, when it may be shared, and how you can control or
        delete your information.
      </p>
    ),
  },
  {
    id: "information",
    heading: "Information We Collect",
    content: (
      <>
        <Subheading>Account Information</Subheading>
        <p>
          We may collect your name, email address, password hash, Google account
          identifier, profile image, and account timestamps. Plaintext passwords
          are not stored; passwords are hashed.
        </p>
        <Subheading>Gmail Information</Subheading>
        <p>
          When you connect Gmail, we may process the sender, subject, message
          date, relevant email content, Gmail message ID, and payment-related
          information extracted from relevant payment or subscription emails.
          This access is requested solely to support payment and subscription
          detection.
        </p>
        <Subheading>Payment and Subscription Information</Subheading>
        <p>
          We may store service or merchant, amount, currency, payment type,
          payment date, billing cycle, next billing date, payment or transaction
          ID, Gmail message ID, category, confidence score, subscription
          status, and ignored timestamp.
        </p>
      </>
    ),
  },
  {
    id: "use",
    heading: "How We Use Information",
    content: (
      <p>
        We use information to create and manage accounts, authenticate users,
        connect Gmail, scan relevant payment and subscription emails, detect
        payments, group recurring payments, calculate analytics and estimated
        savings, identify potential subscription leaks, provide insights and
        renewal views, provide exports and account/data-management features, and
        maintain and secure the service.
      </p>
    ),
  },
  {
    id: "gmail-permissions",
    heading: "Gmail Permissions",
    content: (
      <div className="legal-highlight">
        <p>
          Gmail access is optional. SubSense AI uses Gmail read-only access (
          <strong>gmail.readonly</strong>), and never requests your Gmail
          password. You authorize Google directly through Google’s consent flow.
          Gmail data is used for payment and subscription detection, and you can
          disconnect Gmail at any time.
        </p>
      </div>
    ),
  },
  {
    id: "storage",
    heading: "How We Store Information",
    content: (
      <ItemList>
        <li>Passwords are hashed with bcrypt.</li>
        <li>Gmail refresh tokens are encrypted.</li>
        <li>Payment information is stored in the application database.</li>
        <li>Authentication is required for protected user data.</li>
        <li>
          User-specific database queries are used to prevent cross-account
          access.
        </li>
      </ItemList>
    ),
  },
  {
    id: "security",
    heading: "Data Security",
    content: (
      <p>
        Current measures include password hashing, authenticated APIs, Gmail
        read-only access, encrypted Gmail refresh tokens, OAuth state protection,
        user-specific authorization, and database foreign-key relationships. No
        method of storage or transmission is perfectly secure, so we cannot
        guarantee absolute security.
      </p>
    ),
  },
  {
    id: "automated-processing",
    heading: "AI and Automated Processing",
    content: (
      <p>
        SubSense AI currently uses automated detection rules and calculation
        logic to create payment classifications, analytics, and recommendations.
        Future versions may use AI services to generate explanations or
        recommendations. If an external AI provider is integrated, this policy
        will be updated to describe what information is sent, why it is sent,
        data minimization, and the provider’s retention practices. The current
        implementation does not send user data to an external AI model for this
        purpose.
      </p>
    ),
  },
  {
    id: "sharing",
    heading: "Data Sharing",
    content: (
      <p>
        Information may be processed by service providers needed to operate the
        application, such as Google/Gmail, hosting providers, database
        providers, email providers, and AI providers only if actually integrated.
        We do not sell personal information simply for advertising purposes.
      </p>
    ),
  },
  {
    id: "retention",
    heading: "Data Retention",
    content: (
      <p>
        Payment records remain stored until you delete them, your account is
        deleted, or another applicable retention rule applies. We do not state a
        fixed retention period until one is finalized for production.
      </p>
    ),
  },
  {
    id: "controls",
    heading: "User Privacy Controls",
    content: (
      <p>
        You can view your account information, edit your profile name, export
        payment information, disconnect Gmail, delete scanned payment data, and
        delete your account through the application’s available controls.
      </p>
    ),
  },
  {
    id: "disconnect",
    heading: "Disconnecting Gmail",
    content: (
      <p>
        When Gmail is disconnected, the Gmail connection information is removed
        or disabled according to the application implementation and future
        Gmail synchronization stops. Previously stored payment information is
        not automatically deleted.
      </p>
    ),
  },
  {
    id: "delete-scanned",
    heading: "Deleting Scanned Data",
    content: (
      <p>
        When you delete scanned data, stored payment records are deleted. Your
        account information remains unless you separately delete your account.
      </p>
    ),
  },
  {
    id: "delete-account",
    heading: "Deleting Your Account",
    content: (
      <p>
        Account deletion is permanent and is intended to remove your account and
        associated payment information according to the application’s database
        deletion process.
      </p>
    ),
  },
  {
    id: "browser-storage",
    heading: "Cookies and Local Storage",
    content: (
      <p>
        The current application uses browser local storage for the
        authentication token and dashboard display-density preference. It does
        not currently use HttpOnly cookies for authentication.
      </p>
    ),
  },
  {
    id: "external-sites",
    heading: "Third-Party Websites",
    content: (
      <p>
        Links to external services, including subscription-management websites,
        may take you to third-party websites. Those websites have their own
        privacy policies and terms.
      </p>
    ),
  },
  {
    id: "children",
    heading: "Children’s Privacy",
    content: (
      <p>
        SubSense AI is not intended for children below the minimum age required
        by applicable law. The precise age policy should be finalized before
        production launch.
      </p>
    ),
  },
  {
    id: "international",
    heading: "International Data Processing",
    content: (
      <p>
        Where hosting, database, Google, or future AI providers process
        information internationally, information may be processed in countries
        other than your own, subject to applicable safeguards and law. We do not
        list locations or providers until they are finalized.
      </p>
    ),
  },
  {
    id: "rights",
    heading: "Privacy Rights",
    content: (
      <p>
        Depending on applicable law, you may have rights to access, correct,
        delete, or export information; withdraw Gmail authorization; and request
        information about processing. The exact rights available to you depend
        on your location and applicable law.
      </p>
    ),
  },
  {
    id: "incidents",
    heading: "Security Incidents",
    content: (
      <p>
        We will handle security incidents according to applicable legal
        requirements and our incident-response procedures. This statement does
        not promise a specific certification or response timeframe.
      </p>
    ),
  },
  {
    id: "changes",
    heading: "Changes to Privacy Policy",
    content: (
      <p>
        We may update this Privacy Policy from time to time. The current version
        is identified by its “Last updated” date: September 5, 2026.
      </p>
    ),
  },
  {
    id: "contact",
    heading: "Contact",
    content: (
      <p>
        For privacy questions or requests, contact{" "}
        <a href="mailto:privacy@yourdomain.com">privacy@yourdomain.com</a>.
      </p>
    ),
  },
];

export default function Privacy() {
  return (
    <LegalPage
      title="Privacy Policy"
      subtitle="How SubSense AI collects, uses, stores, and protects your information"
      sections={sections}
    />
  );
}
