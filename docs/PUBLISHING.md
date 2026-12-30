# Publishing

Steps that need the owner's accounts. Checked against the linked documentation on 30 December 2026.

## Once

### 1. Make the repository public

Do this first. The images in the README are loaded from GitHub and stay broken on the Marketplace while the repository is private.

Settings > General > Danger Zone > **Change visibility**. All commits, with the names and email addresses in them, and all Actions logs become public.

Then, under Settings > Advanced Security, enable **Private vulnerability reporting**. `SECURITY.md` and the issue forms point to it. ([GitHub](https://docs.github.com/en/code-security/security-advisories/working-with-repository-security-advisories/configuring-private-vulnerability-reporting-for-a-repository))

### 2. Create the Marketplace publisher

1. Sign in with a Microsoft account at <https://marketplace.visualstudio.com/manage>.
2. Click **Create publisher**. The ID must be `tsurg`, as in `package.json`. It cannot be changed later. The name is shown to users.
3. Read the [publisher agreement](https://aka.ms/vsmarketplace-agreement) before you accept it. It wants what an extension does with data to be in the README (section 8), and something published within 60 days.

### 3. Upload the first version by hand

This needs no token.

```sh
npm ci
npm run package
```

On the [publisher page](https://marketplace.visualstudio.com/manage), choose **New extension** > **Visual Studio Code** and upload the `.vsix`. It appears after a virus scan.

### 4. Let GitHub publish the next ones

**Trusted Publishing** is what the [VS Code documentation](https://code.visualstudio.com/api/working-with-extensions/publishing-extension#secure-automated-publishing-to-visual-studio-marketplace) recommends. It stores no token.

1. On the publisher page, open **Trusted Publishing** > **Create**.
2. Enter repository owner `Tsurgcom`, repository `vscodeforces` and workflow `release.yml`. Leave the environment empty unless the workflow names one.

3. On GitHub, open Settings > Secrets and variables > Actions > **Variables** and add `PUBLISH_MARKETPLACE` with the value `true`. Until then, a release only goes to GitHub.

While the repository is private, a new policy lapses after 48 hours without a release.

### 5. Open VSX (optional)

This is the registry that VSCodium and other editors use. ([Steps](https://github.com/eclipse-openvsx/openvsx/wiki/Publishing-Extensions))

1. Register at [eclipse.org](https://accounts.eclipse.org/user/register), with your GitHub username filled in.
2. Log in to <https://open-vsx.org> with GitHub. In Settings > Profile, log in with Eclipse and sign the Publisher Agreement.
3. In Settings > Access Tokens, generate a token.
4. Create the namespace: `npx ovsx create-namespace tsurg -p <token>`
5. Save the token as the secret `OVSX_PAT`: on GitHub, open Settings > Secrets and variables > Actions > **New repository secret**. Or run `gh secret set OVSX_PAT` and paste it when asked, so that it does not end up in the shell history.
6. To lose the "unverified" warning, [claim the namespace](https://github.com/eclipse-openvsx/openvsx/wiki/Namespace-Access). That is a public issue on GitHub.

## Every release

1. Set the version in `package.json` with `npm version <X.Y.Z> --no-git-tag-version`, and describe it in `CHANGELOG.md`.
2. Commit to `main`. The release runs the tests on Linux itself, and nothing waits for the checks on Windows and macOS.
3. Tag that commit, with the same version as in `package.json`:

   ```sh
   git tag vX.Y.Z
   git push origin vX.Y.Z
   ```

4. Look at the run under Actions, and then at the [Marketplace page](https://marketplace.visualstudio.com/items?itemName=tsurg.codeforces).

A version can be published only once. If something is wrong, release a higher one. Don't remove the extension: its name could then never be used again.
