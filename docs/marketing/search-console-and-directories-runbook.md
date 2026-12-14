# Search Console, Bing and directories: ready to run

Prepared 2026-12-14. **Nothing here has been done.** Each step below needs the founder's yes in
chat, once per step. After a yes, the agent drives Chrome. Passwords, verification codes and
account connection stay the founder's (1Password autofill is the founder's approval).

Why this matters: a standard web search for the brand name found no DeclutrMail page on
2026-12-14, the same result as 2026-11-17 (`seo-skills-audit-2026-11-17.md` A1). Search Console
shows whether Google has indexed the site and which queries reach it. Directory listings are the
cheapest way to earn the third-party mentions that rankings and AI answers lean on.

## 1. Google Search Console (card 21)

| Step | Who     | What                                                                                                                                                                            |
| ---- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | Founder | Say "approve Search Console".                                                                                                                                                   |
| 2    | Agent   | In Chrome, open Search Console, choose **URL prefix** `https://declutrmail.com/`, pick the **HTML tag** method and read the token. The founder signs in if Google asks.         |
| 3    | Agent   | One line in `apps/web/src/app/layout.tsx`: add `google: '<token>'` to `verification` (the Bing tag is already there). A token is public by design. Ship it as a normal PR.      |
| 4    | Agent   | After the deploy, click **Verify**, then **Sitemaps → Add** `https://declutrmail.com/sitemap.xml`. Record the submitted and discovered counts, and the Pages report, in the PR. |
| 5    | Agent   | Request indexing for `/`, `/connect`, `/compare` and the new `/vs/cleanfox`, `/vs/inbox-zapper`, `/vs/chuck`. Google caps manual requests per day, so stop where it says so.    |

Why URL prefix and the HTML tag: it needs no DNS change and the layout already carries a
verification tag. A domain property (DNS TXT) also covers `app.declutrmail.com`, but needs DNS
access; choose it only if the founder prefers.

## 2. Bing Webmaster Tools

`layout.tsx` already serves `msvalidate.01`, so the site was set up in Bing at some point. Not
checked: whether it is still verified, or whether the sitemap is submitted. Needs the same kind
of yes.

| Step | Who     | What                                                                                            |
| ---- | ------- | ----------------------------------------------------------------------------------------------- |
| 1    | Founder | Say "approve Bing".                                                                             |
| 2    | Agent   | Open Bing Webmaster Tools, confirm the site shows as verified, confirm `sitemap.xml` is listed. |
| 3    | Agent   | Record the indexed-pages count. IndexNow (this PR) then keeps Bing current after each deploy.   |

IndexNow itself needs no account. After this PR merges, the first Production deploy should run
the `IndexNow submit` workflow; check it went green.

## 3. Directories (card 22)

Copy is already written and sourced: [directory-submissions.md](directory-submissions.md) blocks
T, O, S, L, F, C and Q (rules in section 1 of that file) and
[mcp-directory-submissions.md](mcp-directory-submissions.md) for the two assistant directories.
That file's cost and link-type facts were read on **2026-09-19**. The agent re-reads each
directory's own page on the day and reports any change before asking.

Suggested order, best expected return first. Each is its own yes.

| #   | Directory                        | Why first                                                             | Founder does                                                            |
| --- | -------------------------------- | --------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| 1   | AlternativeTo                    | "alternative to X" searches already land on it (audit 2026-11-17, A3) | Create or sign in to an account; the agent fills the form               |
| 2   | SaaSHub                          | Same intent, alternatives pages                                       | Same                                                                    |
| 3   | Claude Connectors Directory      | The connector is live; `/connect` and the tool list are the listing   | Fill the test account (mcp doc, "Test account"); never paste it in chat |
| 4   | ChatGPT app directory            | Same connector                                                        | Same                                                                    |
| 5   | G2 (claim profile)               | Free to claim (per the 2026-09-19 read); review site buyers search    | Create the vendor account                                               |
| 6   | Indie Hackers, Uneed, TinyLaunch | Free listings with lasting pages                                      | Accounts                                                                |

Not in this list on purpose: paid listings (BetaList, Futurepedia), Product Hunt and Hacker News
(launch-day surfaces with their own timing, `directory-submissions.md` section 4), and anything
that asks for a backlink from the site.

Every listing uses the tagged link from the tracker, the trust line verbatim ("We never fetch or
store full email contents."), the five verbs, and no personal identity of the maker.
