# Debt Ledger Development Guidelines

## Documentation

- Update this file with every project change. Write it in English for agents and keep the guidance aligned with features, fixes, design, data, configuration, and workflow changes.
- Keep README.md short and approachable in Traditional Chinese. Update its user-facing instructions when the experience or basic setup changes.

## Product behavior

- The debt ledger is a single-page Vite app for tracking one current balance per person. The overview under `債務狀況` and the record picker list people with an outstanding balance in descending absolute amount order. Use the displayed name to break ties. The summary and the rows show signed amounts. Red marks positive amounts, green marks negative amounts, and gray marks a zero net balance. Preserve the signs alongside color.
- Label the adjustment field `新增記錄`, explain that it adds to the current balance, and preview the signed adjustment. Correcting a balance replaces it. The correction form uses `應付` for positive balances and `應收` for negative balances.
- Open the record view from the overview's primary `新增記錄` action. Keep the `#add` route and provide a return link inside the record view. After saving an adjustment or creating a person with the first amount, return to the overview and replace the entry in browser history so Back skips the submitted form.
- Users enter their first nonzero amount when adding a virtual or Google-linked person. Existing people are selected from the horizontal picker to enter an adjustment. A resulting zero removes that person from both views. The mobile keypad and desktop input both support decimals, parentheses, and standard four-operation precedence using `+ - * /` and `()`.
- In the new-person dialog, the binding owner can select a Google account settled less than six calendar months ago to prefill the name and address. List the most recent first and omit targets with an active outgoing share. Re-adding requires a new nonzero amount.
- On mobile, show the person picker's swipe and advance control only while its content overflows. At the end, offer a way to return to the beginning. Show operation feedback in an upper-center status toast that fades upward and respects reduced-motion preferences. Keep the toast visible within an active dialog when it reports that dialog's operation.
- The selected person in the record view can be linked to Google or have their Google account changed by the share owner. Reuse the sharing dialog and follow the new record ID when a virtual person is linked so the selection and any pending amount stay in place.
- The UI uses paper-toned surfaces, ruled rows, and aligned amount columns with a dark counterpart. Keep the layout responsive and make monetary values visually distinct from labels. The favicon and PWA icons use a cream dollar sign on forest green. Keep the maskable and Apple touch icon backgrounds opaque. When changing the theme backgrounds, keep the CSS, the initial theme color in index.html, and the light PWA manifest color aligned.

## Data and access

- The amount field stores signed TWD values with at most two decimal places and an absolute limit of NT$99,999,999 per record. A positive balance means the viewer owes money. A negative balance means they are owed money. Use the exact expression evaluator and cent-based sum in src/ledger.js.
- Virtual people live under `users/{uid}/people/{id}` and are private to the owner. Shared balances are stored in `sharedDebts` from the owner's perspective. The recipient sees the opposite sign. Keep this conversion for viewing, adding, and correcting amounts.
- Shared records are available automatically to the verified Google email in `targetEmail`. Subscribe to membership and normalized email matches in one OR query so an existing accepted share appears only once. In rules for this query, read each field with a default because a query branch constrains only its own field. Retain legacy membership and invitation documents for compatibility with older clients. Keep amount edits restricted to the existing membership or matching verified email.
- Use Firestore transactions for adjustments, virtual-to-shared conversion, unlinking, and changes to the recipient. Changing the recipient preserves the shared record and balance, resets the legacy membership to the owner, and grants access to the new verified Google email. The binding owner controls changes to the recipient.
- When either participant settles a shared balance, atomically remove the share, invitation, and binding. Save the latest name, email, share ID, and server settlement timestamp privately under `users/{uid}/recentPeople/{emailHash}` for the binding owner. Rules verify the archived identity against the original share and require all three removals in the same commit. Rebinding consumes the recent entry. A virtual zero is deleted directly. The watcher hides legacy zeros and retires them from server snapshots after rechecking the amount in a transaction. Keep accepting old-client zero writes during rollout.
- When the new-person dialog receives a server snapshot, query the owner's recent people at or before the six-calendar-month cutoff and delete them from Firestore in bounded transactions. Recheck each timestamp in the transaction to preserve an account that settled again after the query. Use the same cutoff to display suggestions. Cleanup uses the existing owner delete rule.
- Use Firebase Authentication with Google sign-in and browser-local persistence. Initialize the popup only on the sign-in action. Hide ledger content until authentication resolves. Clear personal data on account changes and sign-out. The account menu updates the Firebase display name for future shared records and also supports signing out.

## Code and verification

- index.html defines the views and dialogs. src/app.js binds UI state and actions. src/amount-keypad.js handles touch input, src/ledger.js handles money operations, src/firebase.js handles transactions and subscriptions, and src/sharing.js manages Google account binding and sharing settings.
- Use Node.js 24.12 or later. Run `npm ci` and `npm run dev` for local work. Supply the four Firebase Web settings listed in .env.example through .env.local or the Cloudflare build environment. Authorize localhost and the live domain in Firebase. Publish firestore.rules to the matching Firebase project.
- Use the user's global VS Code lint and format settings. Keep LF in text files. Run `npm run format`, `npm run check`, and `npm run build` as appropriate. The checker reads VS Code settings and the installed Prettier extension. Set `VSCODE_USER_SETTINGS` and `VSCODE_EXTENSIONS_DIR` when using a non-default installation or profile.
- For markup or styling changes, use Nu HTML Checker on index.html and the generated dist/index.html. Run its `--css` check on src/styles.css and cross-check with the W3C CSS Validation Service where available. The CSS service may report that it cannot statically check custom properties. VS Code's configured Prettier may retain trailing slashes on void elements, which Nu reports as informational messages. Keep one visible main landmark in each authentication state.
- The Vite build generates the PWA service worker. Offline caching contains project-owned static assets only. Ledger data and authentication requests stay online. Installation uses browser controls. Use `npm run preview` to verify installation and offline behavior.

## Release workflow

- Configure `git config core.hooksPath .githooks` in each checkout. The pre-push hook checks the commits being pushed. Use a feature branch and pull request for protected main. Use the repository's auto-merge workflow when the change is ready.
- Update and publish firestore.rules before merging app changes that depend on new storage rules or sharing permissions. Verify the behavior with the local Firestore emulator when changing access or transactions.
- Cloudflare Workers Builds deploys main to bill.chuen666666.com using `npm run build` and `npx wrangler deploy`. The Wrangler configuration serves dist/ as static assets. Confirm the resulting Cloudflare build and the new content on the live domain.
- Keep the top-level `previews` block in wrangler.jsonc. Cloudflare Workers Builds uses `npx wrangler preview` for branch previews, which requires this block even when its settings are empty.
