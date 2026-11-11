# Making the repository public

A checklist for the day the repository goes public. Do it in this order.

## 1. Remove the personal email address from history

A few old commits still contain a personal email address. It was later removed from the files, but git history keeps
it. Rewrite history before going public.

Install [git-filter-repo](https://github.com/newren/git-filter-repo), then work on a fresh clone:

```
git clone --no-local <path-to-your-repo> daybook-clean
cd daybook-clean
```

Make a replacements file, for example `replacements.txt`, outside the repository. Each line is `old==>new`. Use the real
address on the left side only in this file, and never commit it:

```
<personal-email>==>user@example.com
```

Run:

```
git filter-repo --replace-text ../replacements.txt
```

Check that the address is gone from every commit and every file:

```
git log --all -p -S"<personal-email>" --oneline
git grep -n "<personal-email>" $(git rev-list --all) | head
```

Both should print nothing. Then add the remote back (filter-repo removes it) and force-push every branch and tag:

```
git remote add origin https://github.com/ncbudd/daybook.git
git push --force --all origin
git push --force --tags origin
```

This changes the hash of every commit from the first affected commit onward, and so the tags move too. Anyone with a
clone must clone again. GitHub Releases keep their tag names but point at the new commits: check each release still
points at the right one. Commit messages and author fields are covered by `--replace-text` only for the message and
file text. If the address is also in an author or committer field, use a `--mailmap` file as well.

Do this before flipping visibility. Once the repository is public, assume the old hashes were copied.

## 2. Check the authors

```
git log --format='%an <%ae>' | sort | uniq -c
```

Every line should be the GitHub noreply identity (`Ncbudd`) or the upstream author. Nothing else.

## 3. Make the repository public

```
gh repo edit ncbudd/daybook --visibility public --accept-visibility-change-consequences
```

## 4. Make the container image public

In the GitHub package settings for `ghcr.io/ncbudd/daybook`, change visibility to public. After that:

```
docker logout ghcr.io
docker pull ghcr.io/ncbudd/daybook:release
```

works without a login.

## 5. Turn on private vulnerability reporting

Repository Settings, Code security, Private vulnerability reporting: enable. `SECURITY.md` and the issue template link
point to it.

## 6. Verify

- The badges at the top of the README render (release, image, license, tests).
- The latest release page shows `Daybook-X.Y.Z.apk` and `SHA256SUMS.txt`, and they download without signing in.
- In the app, Settings, About, Source code opens `https://github.com/ncbudd/daybook/tree/vX.Y.Z` for the installed
  version, and the tag exists.
- [Obtainium](https://github.com/ImranR98/Obtainium) can add `https://github.com/ncbudd/daybook` and finds the APK.
- The raw links in [install.md](install.md) work: `curl -fsSL https://raw.githubusercontent.com/ncbudd/daybook/main/docker/example.env`.
- A clean `docker compose up -d` from the quick start in the README runs.
