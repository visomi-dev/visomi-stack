Effective January 1, 2027.

This policy explains what data Stack uses, why it uses it and what you can ask for. It covers the public site, sign-in, the account dashboard, Cloud Example and Vault Example at `stack.visomi.dev`.

## The main points

- We use your email address and sign-in methods to let you into your account and protect it.
- If you sign in with Google, we receive your email address and your Google account identifier. We don't ask for access to your Gmail, contacts or files.
- The server can read Cloud Example notes. Vault Example notes are encrypted in your browser, and the server doesn't have the keys to read them.
- We don't sell your data or use it for advertising.
- To see, correct or delete your data, write to [hi@visomi.dev](mailto:hi@visomi.dev).

## Who is responsible for your data

Stack is run by an individual in Mexico City, Mexico. For any privacy question or request, write to [hi@visomi.dev](mailto:hi@visomi.dev).

## Your account data

- **Account.** We keep an identifier, your email address, the date you verified it, the date the account was created, its role and its security status.
- **Password.** If you set one, we keep a cryptographic hash to check it. We don't keep the password.
- **Passkeys.** We keep the public key, an identifier, the passkey's name, what it is used for, technical details about the authenticator, a use counter and the dates it was added, used and removed. The private key stays on your device or with your passkey provider. We don't receive your fingerprint or face.
- **Sessions.** We keep a session identifier, the account, how you signed in and the dates. We also keep the type of app you used (web, Android, iOS, macOS, Windows or Linux). If the app sends no recognized type, we record web. A session lasts 30 days at most.
- **Codes and sign-in requests.** The codes we email last up to 10 minutes. We keep a cryptographic hash of the code, what it is for, the attempts, the dates and the related email address.
- **Native app sign-in.** When you approve the sign-in, we keep the original session identifier and a copy of your sign-in details. We also keep a cryptographic hash made from the one-time code, the app identifier, its return address and a verification value from the app. The code expires after 60 seconds. We delete the record when the code is exchanged or, if it expires unused, when another native sign-in is approved. If Stack redirects you to Google to sign in, we also keep the link back to the confirmation page with the sign-in request. That link includes the app identifier, its return address and two verification values from the app.
- **Abuse prevention.** We limit repeated attempts with temporary counters. Some are calculated from your IP address or account data.

We use this data to create your account, check your identity, keep you signed in, help you recover access and prevent abuse.

## Sign in with Google

This option only appears when it is available. When you choose it, you go to a Google page and then return to Stack. We don't load Google code on our pages.

- **What we receive.** We only ask Google for the `openid` and `email` permissions. We receive your Google account identifier, your email address, whether it is verified and, if your account belongs to an organization, its domain. We don't ask for your name, your photo or access to other Google services.
- **How we use it.** We use it to create your Stack account, link it to Google, let you sign in and confirm it's you before an important change. In some cases we also send a code to that email address.
- **What we keep.** We keep your Google account identifier and your email address. We don't keep the tokens Google sends.
- **Who it is shared with.** We don't sell this data, use it for advertising or use it to train artificial intelligence models. It only passes through the providers that host Stack and send its emails.
- **How it is protected.** The data travels over HTTPS. The server checks Google's response and uses the tokens only for that step.
- **How long we keep it.** We keep it with your account. If you disconnect Google, the link stops working, but a record marked as removed stays until it is deleted. Records of each sign-in attempt, including your identifier and email address, are not deleted automatically, even if you don't finish creating the account.
- **How to ask for deletion.** Write to [hi@visomi.dev](mailto:hi@visomi.dev). You can also remove Stack's access from [your Google account](https://myaccount.google.com/connections). That doesn't delete what Stack has already kept.

## Cloud Example

The server can read the title and text of these notes. It uses them to save and show the notes, and to search by title. It also keeps permissions, dates and versions.

You decide whether to share a space. The space owner can see the email addresses of the accounts with access and remove their permission. A sharing link lasts seven days. After it expires, people who already joined keep their access until it is removed.

If you delete a note, we delete its title and text and keep a minimal record without content. Notes stop being available 90 days after they are created. Their content is deleted when another note is created in that space, so it can stay stored for longer.

## Vault Example

Your browser encrypts notes before sending them. The server keeps encrypted copies and doesn't have the keys to read them. The 12 recovery words are created and used on your device. If you lose all your keys and recovery options, we can't open the vault for you.

The server can see the data it needs for syncing: account, vault and device identifiers, public keys, permissions, sizes, versions and dates.

You can delete the whole vault from the app. This deletes the encrypted copies in the cloud and their records in the live database. Encrypted copies can remain on your devices. If you delete a single item, its encrypted data is kept for at least 30 days. There is currently no automatic cleanup after that period. While the vault exists, a minimal record without the content also remains.

Browser notifications are optional and off by default. You can turn them on under **Notifications**.

- **What we keep.** We keep a subscription identifier, the date it was created, the delivery address and the language. We also keep a public key and a secret to encrypt messages. We link the subscription to your account and session. If the browser provides a Vault device identifier, we link it to that device too.
- **What we send.** The message is encrypted for your browser. It contains only a version number and the type of notice. Your browser shows a preset message. You can send yourself a test notice.
- **When we delete it.** We delete the server record when you turn notifications off in Stack, replace the subscription or sign out. We also delete it when the session or linked Vault device is revoked or deleted, when the push service reports the subscription is gone, or when your account is deleted. If your session expires, it stops receiving notices. Session expiry and blocking notifications in your browser don't automatically delete the server record.

## Cookies and data in your browser

- **Session cookie.** When you use your account, Stack uses one necessary cookie of its own to keep you signed in. It lasts up to 30 days, and scripts on the page can't read it. We don't use advertising cookies.
- **Preferences.** Your browser keeps your theme and your choice about sharing usage data until you change or clear them.
- **Temporary data.** A tab can keep an invitation or a pending step while you finish signing in or setting up the vault.
- **Vault.** Your browser keeps encrypted notes, protected keys and pairing and sync data. They have no expiry date.
- **Notifications.** Your browser keeps your notification permission, the subscription and the code that runs in the background to show notices. When you turn notifications off in Stack, we ask your browser to remove its subscription. The subscription can stay in your browser after the server record is deleted, for example when you sign out.

If you clear the site's data, you can lose vault keys that exist only in that browser.

## Visits, usage and errors

Sharing usage data is optional and off by default. If you choose **Share**, we receive visit counts by page type and language, predefined usage events, performance measurements and error categories. They don't include full addresses, identifiers for people, note content or original error messages. We don't collect this data on Vault pages.

You can change your choice in the [privacy settings](/en/privacy/). We also respect the Global Privacy Control and Do Not Track signals. If an error happens while sharing is off, you can review a short report and decide whether to send it.

Separately, the server records technical diagnostics, such as the type of operation, how long it took and its result. Those records don't include your email address, your IP address or the content of your notes. Operation traces are configured to expire after 48 hours. Server logs also go to our hosting provider, which keeps them under its own rules. Visit counts from 90 or more days ago are deleted when a new visit arrives, so they can stay for longer.

## Who we share data with

We use these providers to run Stack:

- **Railway:** hosts the application, the database and the encrypted files. The servers are in Virginia, United States.
- **Cloudflare:** receives connections to the site and passes them to our server.
- **Mailgun:** sends verification, sign-in, security and invitation emails. It receives your email address and the content of the message.
- **Google:** handles Google sign-in if you choose it.
- **Browser push services:** the service your browser uses, such as Google, Mozilla, Apple or Microsoft, delivers the encrypted message. It receives the delivery address and the type of notice.

This means your data is processed outside Mexico. Railway and Cloudflare also receive technical data about your connection, such as your IP address, to deliver the site. Providers can keep technical logs and backups under their own rules.

When you share a Cloud Example space, the people with access also see its content.

## How long we keep data

We keep your account data for as long as the account exists. There is currently no way to delete the account from the app, so you need to ask by email. Expired sessions, codes and counters stop working, but some records are not deleted automatically.

Deleting data in Stack doesn't immediately remove copies that may exist in a provider's backups, on your devices or with people you shared content with.

## Your rights

You can ask to access your data, have us correct it, have us delete it, have us stop using it for certain purposes, or withdraw your consent. In Mexico, the first four are known as ARCO rights.

Write to [hi@visomi.dev](mailto:hi@visomi.dev) from your account's email address and tell us what you need. We may ask you to confirm that the account is yours. Don't send passwords, codes or recovery words.

You can also change your sign-in methods, close sessions and delete a vault from the app.

## Security

We use HTTPS, protected session cookies, cryptographic hashes for passwords and in-browser encryption for Vault Example. No system is completely secure. A compromised device or extension can expose what you see on screen, even in an open vault.

## Changes to this policy

If the way we use data changes, we will update this page and its effective date.
