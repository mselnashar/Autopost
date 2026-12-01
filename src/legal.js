/* صفحات الشروط والخصوصية — عامة بدون مفتاح إدارة (تطلبها منصات المطورين مثل تيك توك) */

function page(title, bodyHtml) {
 return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} — Aqwal Bot</title>
<style>
 body { font-family: system-ui, sans-serif; max-width: 720px; margin: 40px auto; padding: 0 16px; line-height: 1.7; color: #222; }
 h1 { font-size: 1.6rem; }
 h2 { font-size: 1.15rem; margin-top: 1.6em; }
 p, li { font-size: 0.98rem; }
</style>
</head>
<body>
${bodyHtml}
</body>
</html>`;
}

const CONTACT = "mselnashar@gmail.com";

export const TERMS_HTML = page("Terms of Service", `
<h1>Terms of Service</h1>
<p><strong>Effective date:</strong> December 1, 2026</p>
<p>Aqwal Bot ("the Service") is a personal automation tool operated by an individual ("the Operator"). It publishes content created or approved by the Operator to the Operator's own social media accounts (including Facebook, Instagram, YouTube, TikTok, and X) through their official APIs.</p>
<h2>1. Use of the Service</h2>
<p>The Service is operated for the Operator's own accounts. Access to the publishing dashboard is restricted to the Operator. By connecting a social media account, you confirm that you are the Operator or are authorized by the Operator to do so.</p>
<h2>2. Connected Accounts</h2>
<p>When you connect a social account, you grant the Service permission to publish content to that account on your behalf, within the scopes you approve during the authorization flow. You can revoke this access at any time from the connected platform's settings or by contacting the Operator.</p>
<h2>3. Content Responsibility</h2>
<p>All content published through the Service is the responsibility of the account owner. The Service does not create contractual obligations with any social platform and is not affiliated with Facebook, Instagram, YouTube, TikTok, or X.</p>
<h2>4. Availability</h2>
<p>The Service is provided "as is" without warranties of any kind. It may be modified, suspended, or discontinued at any time without notice.</p>
<h2>5. Contact</h2>
<p>Questions about these terms: <a href="mailto:${CONTACT}">${CONTACT}</a></p>
`);

export const PRIVACY_HTML = page("Privacy Policy", `
<h1>Privacy Policy</h1>
<p><strong>Effective date:</strong> December 1, 2026</p>
<p>Aqwal Bot ("the Service") is a personal auto-posting tool operated by an individual ("the Operator"). This policy explains what data the Service handles and why.</p>
<h2>1. Data the Service Stores</h2>
<ul>
<li><strong>Account authorization tokens:</strong> OAuth access and refresh tokens for the social accounts you connect (such as YouTube and TikTok), stored solely so the Service can publish content on your behalf.</li>
<li><strong>Content:</strong> text posts, and images or videos queued for publishing. Videos are stored only transiently on cloud storage while a publish operation is in progress, and are deleted after publishing completes.</li>
<li><strong>Operational logs:</strong> timestamps and status records of publish operations, used only to operate and debug the Service.</li>
</ul>
<h2>2. What the Service Does Not Do</h2>
<ul>
<li>No personal data is sold, rented, or shared with third parties.</li>
<li>No advertising, analytics tracking, or profiling.</li>
<li>No data is collected from visitors of connected social accounts or from end users of any platform.</li>
</ul>
<h2>3. Third-Party Platforms</h2>
<p>Publishing is performed through the official APIs of the connected platforms (Meta, Google/YouTube, TikTok, X). Content published to those platforms is governed by their respective privacy policies and terms.</p>
<h2>4. Data Retention and Deletion</h2>
<p>Authorization tokens are kept until you disconnect the account, at which point they are deleted. Transient media files are deleted automatically after publishing. To request deletion of any stored data, contact the Operator.</p>
<h2>5. Security</h2>
<p>Tokens and credentials are stored as encrypted secrets on the hosting platform (Cloudflare) and are never exposed publicly.</p>
<h2>6. Changes</h2>
<p>This policy may be updated from time to time; the effective date above reflects the latest revision.</p>
<h2>7. Contact</h2>
<p>Privacy questions or deletion requests: <a href="mailto:${CONTACT}">${CONTACT}</a></p>
`);
