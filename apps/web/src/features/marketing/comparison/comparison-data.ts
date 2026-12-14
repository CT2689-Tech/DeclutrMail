/**
 * Source-backed public comparison copy.
 *
 * Competitor facts are deliberately limited to claims published on the
 * vendor's own product, help, pricing, or privacy pages. A missing public
 * claim stays `unknown`; it is never completed from memory or a review site.
 */

import { declutrPriceDetail, declutrPriceSummary, WS3_COPY } from '@declutrmail/shared/copy/launch';
import { UNIFORM_UNDO_WINDOW_DAYS } from '@declutrmail/shared/entitlements/undo-window';

import { buildLaunchComparisons } from './comparison-launch-pages';

/**
 * Freshness is per comparison, because verification is per comparison:
 * a page whose sources were re-read today and a page last read in July
 * cannot honestly share one stamp. The visible label and the WebPage
 * JSON-LD `dateModified` both derive from `verifiedIso`, so the two
 * cannot drift apart the way hand-edited literals did (SEO sweep
 * 2026-08-04). Bump a page's date only after re-reading ITS sources.
 */
export function comparisonVerifiedLabel(iso: string): string {
  return `Last verified ${verifiedMonth(iso)}`;
}

/** "October 2026" from an ISO date: the one month format every freshness claim uses. */
function verifiedMonth(iso: string): string {
  return new Date(iso).toLocaleDateString('en-US', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/**
 * Document title for a `/vs` page. The month in it is a freshness claim,
 * so it derives from `verifiedIso` like the visible stamp, instead of a
 * literal that silently outlives the next re-verification.
 */
export function comparisonMetaTitle(comparison: ComparisonDefinition): string {
  if (comparison.metaTitle) return comparison.metaTitle;
  return `${comparison.metaSubject ?? comparison.title} — compared, ${verifiedMonth(comparison.verifiedIso)}`;
}

export type ComparisonSlug =
  | 'clean-email'
  | 'trimbox'
  | 'sanebox'
  | 'leave-me-alone'
  | 'unroll-me'
  | 'gmail-filters'
  | 'gmail'
  | 'meta-muse'
  | 'mailstrom'
  | 'inboxpurge'
  | 'mailmop'
  | 'cleanfox'
  | 'inbox-zapper'
  | 'chuck';

export type EvidenceState = 'supported' | 'limited' | 'not-supported' | 'unknown' | 'native';

export interface ComparisonCell {
  readonly summary: string;
  readonly detail?: string;
  readonly state: EvidenceState;
}

export interface ComparisonRow {
  readonly label: string;
  readonly declutrMail: ComparisonCell;
  readonly competitor: ComparisonCell;
}

export interface ComparisonSource {
  readonly label: string;
  readonly url: string;
  readonly note: string;
}

export interface ComparisonDefinition {
  readonly slug: ComparisonSlug;
  readonly name: string;
  readonly category: string;
  /** ISO `YYYY-MM-DD` this page's retained claims were checked against its sources. */
  readonly verifiedIso: string;
  readonly title: string;
  readonly description: string;
  /**
   * Document title when it should differ from `${title} — compared, <verified month>`.
   * Does not change the visible page heading or `description`.
   */
  readonly metaTitle?: string;
  /**
   * Shorter subject for the dated document title when `title` would push it
   * past about 60 characters. Does not change the visible page heading.
   */
  readonly metaSubject?: string;
  /** Meta description when it should differ from the visible `description`. */
  readonly metaDescription?: string;
  readonly verdict: string;
  readonly indexSummary: string;
  readonly primaryUnit: string;
  readonly providerScope: string;
  readonly publicEntryPoint: string;
  readonly chooseCompetitor: {
    readonly headline: string;
    readonly points: readonly string[];
  };
  readonly chooseDeclutrMail: {
    readonly headline: string;
    readonly points: readonly string[];
  };
  readonly rows: readonly ComparisonRow[];
  readonly sources: readonly ComparisonSource[];
}

// This sentence carries TWO numbers: the Activity Undo window (ours —
// derived from UNIFORM_UNDO_WINDOW_DAYS, hedged only while the ladder
// diverges) and Gmail Trash's own retention (Google's, always literal).
// Lifted out of `DECLUTR` (rather than a ternary inline in the `as const`
// object below) so the object's const assertion never has to reason about
// a computed value.
const recoveryDetail =
  (UNIFORM_UNDO_WINDOW_DAYS === null
    ? 'Archive, Later, and Delete use the plan Activity Undo window.'
    : `Archive, Later, and Delete use the ${UNIFORM_UNDO_WINDOW_DAYS}-day Activity Undo window.`) +
  ' Delete also has separate Gmail Trash recovery, normally up to 30 days. Unsubscribe is not a reversible DeclutrMail action.';

const DECLUTR = {
  focus: {
    summary: 'A guided sender-by-sender cleanup',
    detail:
      'Rank senders, inspect the effect, then choose Keep, Archive, Unsubscribe, Later, or Delete.',
    state: 'supported',
  },
  providers: {
    summary: 'Gmail and Google Workspace',
    detail: WS3_COPY['ws3.vs.declutr.providers.detail'],
    state: 'limited',
  },
  existingMail: {
    summary: 'Yes — by sender',
    detail:
      'Archive and Later act on matching current inbox mail. Delete can also include archived mail when you explicitly choose that scope. Unsubscribe alone does not move existing mail.',
    state: 'supported',
  },
  futureMail: {
    summary: 'Separate Autopilot rules',
    detail:
      'Autopilot rules are configured separately and previewed before they run. New-sender Later and Delete rules always wait for your approval; other rules, including your own Archive rules, can act automatically if you choose. A one-time Archive or Later action does not automatically become a future-mail rule.',
    state: 'limited',
  },
  unsubscribe: {
    summary: 'When the sender provides an unsubscribe method',
    detail:
      'Standards-based one-click requests can be submitted directly. Mailto opens a prepared Gmail draft that you send. The sender controls whether and when delivery stops; unsupported senders stay explicit.',
    state: 'limited',
  },
  preview: {
    summary: WS3_COPY['ws3.vs.declutr.preview.summary'],
    detail:
      'Archive, Later, Unsubscribe, and Delete use a confirmation preview. Keep is an inline sender decision.',
    state: 'supported',
  },
  recovery: {
    summary: 'Recorded in Activity when recovery is available',
    detail: recoveryDetail,
    state: 'limited',
  },
  data: {
    summary: 'Listed Gmail details, including the preview snippet',
    detail: 'Full message bodies and attachments are not fetched.',
    state: 'supported',
  },
  funding: {
    // Not "Subscriptions only": the Backlog Pass is a one-time payment.
    summary: 'Paid plans',
    detail:
      'The published privacy policy states that Gmail data is not sold and is not used for advertising of any kind, and that it is not transferred to third parties except the subprocessors needed to run the service or an app the user connects and approves.',
    state: 'supported',
  },
  price: {
    summary: declutrPriceSummary(),
    detail: declutrPriceDetail(),
    state: 'supported',
  },
} as const satisfies Record<string, ComparisonCell>;

/** Preview summary plus the recovery detail, one shared cell on every /vs page. */
const previewAndRecovery: ComparisonCell = {
  summary: DECLUTR.preview.summary,
  detail: `${DECLUTR.preview.detail} ${DECLUTR.recovery.detail}`,
  state: DECLUTR.recovery.state,
};

const cleanEmail: ComparisonDefinition = {
  slug: 'clean-email',
  name: 'Clean Email',
  category: 'Broad cleanup suite',
  verifiedIso: '2026-10-13',
  title: 'DeclutrMail vs Clean Email',
  description:
    'A source-backed comparison of DeclutrMail and Clean Email for Gmail cleanup, automation, unsubscribe, privacy, and pricing.',
  verdict:
    'Clean Email is the broader multi-provider cleanup suite. DeclutrMail is the narrower Gmail workflow when you want to make explicit sender decisions with a preview and a durable record of reversible moves.',
  indexSummary:
    'Choose between a broad smart-folder cleanup suite and a Gmail workflow that previews manual Archive, Later, and Delete before they run.',
  primaryUnit: 'Smart folders, groups, senders, and lists',
  providerScope: 'Major providers and IMAP',
  publicEntryPoint: '1,000 messages free; paid price not stated in reviewed help page',
  chooseCompetitor: {
    headline: 'Choose Clean Email for breadth',
    points: [
      'You need Outlook, Yahoo, iCloud, or another IMAP mailbox as well as Gmail.',
      'Smart folders, storage cleanup, sender settings, Screener, and Auto Clean belong in one suite.',
      'You want bulk subscription management and a fuller email-management app.',
    ],
  },
  chooseDeclutrMail: {
    headline: 'Choose DeclutrMail for deliberate Gmail cleanup',
    points: [
      'Your real unit of work is the sender, not a folder or a stream of messages.',
      'You want to inspect the effect before Archive, Later, Unsubscribe, or Delete runs.',
      'You want a Gmail-specific companion that does not fetch full message bodies or attachments.',
    ],
  },
  rows: [
    {
      label: 'Core approach',
      declutrMail: DECLUTR.focus,
      competitor: {
        summary: 'Broad inbox cleanup and automation suite',
        detail:
          'Smart Folders, bulk filters, Cleaning Suggestions, Unsubscriber, Screener, sender settings, and Auto Clean.',
        state: 'supported',
      },
    },
    {
      label: 'Mailbox support',
      declutrMail: DECLUTR.providers,
      competitor: {
        summary: 'Major providers plus IMAP',
        detail: 'Clean Email publishes support for Gmail, Yahoo, AOL, iCloud, Outlook, and IMAP.',
        state: 'supported',
      },
    },
    {
      label: 'Existing-mail cleanup',
      declutrMail: DECLUTR.existingMail,
      competitor: {
        summary: 'Yes — broad bulk grouping',
        detail:
          'Group and clean by date, size, sender, recipient, smart folder, and other filters.',
        state: 'supported',
      },
    },
    {
      label: 'Future-mail automation',
      declutrMail: DECLUTR.futureMail,
      competitor: {
        summary: 'Yes — premium sender settings and Auto Clean',
        detail:
          'Published options include Block, Mute, Deliver to Folder, Trash After, and Keep Newest.',
        state: 'supported',
      },
    },
    {
      label: 'Unsubscribe',
      declutrMail: DECLUTR.unsubscribe,
      competitor: {
        summary: 'Bulk Unsubscriber',
        detail: 'Bulk Unsubscriber sends unsubscribe requests.',
        state: 'supported',
      },
    },
    {
      label: 'Preview and recovery',
      declutrMail: previewAndRecovery,
      competitor: {
        summary: 'Optional five-second Quick Cancel; durable undo not stated',
        detail:
          'Quick Cancel delays cleaning for five seconds when enabled and is off by default. This is a pre-execution cancel window; a durable, universal undo period is not stated in the reviewed pages.',
        state: 'unknown',
      },
    },
    {
      label: 'Email-data posture',
      declutrMail: DECLUTR.data,
      competitor: {
        summary: 'Vendor says it accesses envelope and header information',
        detail:
          'Its privacy policy (last updated October 9, 2026) says bodies are never downloaded or accessed by its systems. Its feature page also offers in-app reading and replies; these are vendor statements, not an independent audit.',
        state: 'limited',
      },
    },
    {
      label: 'Public starting point',
      declutrMail: DECLUTR.price,
      competitor: {
        summary: 'Up to 1,000 messages free; 14-day premium trial',
        detail:
          'From $9.99 a month or $29.99 a year for 1 account, per Clean Email’s plans page. Higher tiers cost more.',
        state: 'supported',
      },
    },
  ],
  sources: [
    {
      label: 'Clean Email features',
      url: 'https://clean.email/features',
      note: 'Bulk cleanup, Smart Folders, Unsubscriber, Screener, Auto Clean, providers, and privacy claims.',
    },
    {
      label: 'Clean Email free trial and subscriptions',
      url: 'https://clean.email/help/accounts/free-trial-and-subscriptions',
      note: 'Free limits, trial, premium-only features, sender settings, and subscription model.',
    },
    {
      label: 'Clean Email Quick Cancel',
      url: 'https://clean.email/help/cleaning/canceling-accidental-action-with-quick-cancel',
      note: 'Optional five-second delay before execution, disabled by default.',
    },
    {
      label: 'Clean Email privacy policy',
      url: 'https://clean.email/privacy',
      note: 'Vendor’s current legal description of Gmail-data access and processing.',
    },
    {
      label: 'Clean Email plans',
      url: 'https://clean.email/plans',
      note: 'Paid plan amounts for one account.',
    },
  ],
};

const trimbox: ComparisonDefinition = {
  slug: 'trimbox',
  name: 'Trimbox',
  category: 'In-inbox unsubscriber',
  verifiedIso: '2026-10-13',
  title: 'DeclutrMail vs Trimbox',
  description:
    'A source-backed comparison of DeclutrMail and Trimbox for Gmail unsubscribe, past-email deletion, automation, privacy, and pricing.',
  verdict:
    'Trimbox is the simpler choice when the job is one-click newsletter cleanup inside a Gmail-shaped experience. DeclutrMail covers a wider sender decision set and makes previews and reversible label actions part of the workflow.',
  indexSummary:
    'Choose between fast newsletter opt-outs and a broader Gmail workflow with previews for manual mail moves.',
  primaryUnit: 'Mailing list or unwanted sender',
  providerScope: 'Gmail is clearly documented',
  publicEntryPoint: 'Not publicly stated on reviewed product pages',
  chooseCompetitor: {
    headline: 'Choose Trimbox for a smaller job',
    points: [
      'You mainly want to spot mailing lists, unsubscribe, and delete their old messages quickly.',
      'You prefer a lightweight Gmail-adjacent experience over a separate cleanup dashboard.',
      'Trimbox’s published claim that email data stays on-device is your deciding requirement.',
    ],
  },
  chooseDeclutrMail: {
    headline: 'Choose DeclutrMail for a broader sender decision',
    points: [
      'You need Keep, Archive, Later, and Delete alongside supported unsubscribe flows.',
      'You want impact previews and an activity record for reversible mailbox moves.',
      'You want pricing and plan limits published before connecting Gmail.',
    ],
  },
  rows: [
    {
      label: 'Core approach',
      declutrMail: DECLUTR.focus,
      competitor: {
        summary: 'One-click mailing-list cleanup',
        detail:
          'Identify mailing lists, unsubscribe, and optionally mass-delete old mail from a sender.',
        state: 'supported',
      },
    },
    {
      label: 'Mailbox support',
      declutrMail: DECLUTR.providers,
      competitor: {
        summary: 'Gmail is documented',
        detail:
          'Support for other mailbox providers was not clearly stated on the reviewed current product pages.',
        state: 'unknown',
      },
    },
    {
      label: 'Existing-mail cleanup',
      declutrMail: DECLUTR.existingMail,
      competitor: {
        summary: 'Mass-delete old mail from a sender',
        detail:
          'The official product page presents this as a one-click cleanup after identifying a list.',
        state: 'supported',
      },
    },
    {
      label: 'Future-mail automation',
      declutrMail: DECLUTR.futureMail,
      competitor: {
        summary: 'Not publicly stated',
        detail:
          'No current automation contract was stated on the reviewed primary product and FAQ pages.',
        state: 'unknown',
      },
    },
    {
      label: 'Unsubscribe',
      declutrMail: DECLUTR.unsubscribe,
      competitor: {
        summary: 'One-click unsubscribe',
        detail: 'Trimbox says lists can be unsubscribed without opening the email.',
        state: 'supported',
      },
    },
    {
      label: 'Preview and recovery',
      declutrMail: previewAndRecovery,
      competitor: {
        summary: 'Not publicly stated',
        detail:
          'A pre-action impact preview and durable undo window were not described on the reviewed pages.',
        state: 'unknown',
      },
    },
    {
      label: 'Email-data posture',
      declutrMail: DECLUTR.data,
      competitor: {
        summary: 'Vendor says email data never leaves the device',
        detail:
          'Trimbox’s separate privacy policy describes account, usage, device, tracking, and advertising-related processing; review both statements for your use case.',
        state: 'limited',
      },
    },
    {
      label: 'Public starting point',
      declutrMail: DECLUTR.price,
      competitor: {
        summary: 'Not publicly stated',
        detail:
          'The reviewed official product and subscription-management pages did not publish a current price or free quota.',
        state: 'unknown',
      },
    },
  ],
  sources: [
    {
      label: 'Trimbox product page',
      url: 'https://www.trimbox.io/',
      note: 'Mailing-list detection, one-click unsubscribe, old-mail deletion, and on-device claim.',
    },
    {
      label: 'Trimbox for Gmail',
      url: 'https://www.trimbox.io/trimbox-for-gmail',
      note: 'Current Gmail-specific positioning and cleanup workflow.',
    },
    {
      label: 'Trimbox privacy policy',
      url: 'https://www.trimbox.io/privacy',
      note: 'Current legal description of personal-data, tracking, disclosure, and retention practices.',
    },
  ],
};

const sanebox: ComparisonDefinition = {
  slug: 'sanebox',
  name: 'SaneBox',
  category: 'Importance sorting',
  verifiedIso: '2026-10-13',
  title: 'DeclutrMail vs SaneBox',
  description:
    'A source-backed comparison of DeclutrMail and SaneBox for sender cleanup, importance sorting, training, privacy, providers, and pricing.',
  verdict:
    'SaneBox is strongest when you want new mail continuously sorted by learned importance across providers. DeclutrMail is stronger when you want to work through Gmail’s existing clutter as explicit sender decisions with previews.',
  indexSummary:
    'Choose between learned importance sorting for incoming mail and explicit sender decisions you approve one at a time.',
  primaryUnit: 'Learned sender importance and training folders',
  providerScope: 'Most IMAP/Exchange-style providers',
  publicEntryPoint:
    'Free trial advertised; current price and limits not stated in the reviewed snapshot',
  chooseCompetitor: {
    headline: 'Choose SaneBox for continuous sorting',
    points: [
      'Your main problem is interruption from incoming mail, not a sender-by-sender backlog.',
      'You want trainable folders, snooze options, reminders, no-reply tracking, and do-not-disturb tools.',
      'You need a provider other than Gmail or want the same system across several providers.',
    ],
  },
  chooseDeclutrMail: {
    headline: 'Choose DeclutrMail for explicit cleanup',
    points: [
      'You would rather decide sender outcomes than delegate importance ranking to a trained sorter.',
      'You need a concrete preview before current Gmail messages move.',
      'You want supported mailing-list opt-out, not only future delivery to a trash-training folder.',
    ],
  },
  rows: [
    {
      label: 'Core approach',
      declutrMail: DECLUTR.focus,
      competitor: {
        summary: 'Train importance-sorting folders',
        detail: 'SaneLater and other selectable features sort new mail on the user’s mail server.',
        state: 'supported',
      },
    },
    {
      label: 'Mailbox support',
      declutrMail: DECLUTR.providers,
      competitor: {
        summary: 'Broad provider support',
        detail: 'SaneBox publishes support for Gmail and most provider-hosted IMAP-style accounts.',
        state: 'supported',
      },
    },
    {
      label: 'Existing-mail cleanup',
      declutrMail: DECLUTR.existingMail,
      competitor: {
        summary: 'Gradual backlog sorting',
        detail: 'SaneBox says initial SaneLater backlog processing happens gradually overnight.',
        state: 'supported',
      },
    },
    {
      label: 'Future-mail automation',
      declutrMail: DECLUTR.futureMail,
      competitor: {
        summary: 'Core behavior',
        detail: 'New mail is left in Inbox or moved to a selected Sane folder as it arrives.',
        state: 'supported',
      },
    },
    {
      label: 'Unsubscribe or block',
      declutrMail: DECLUTR.unsubscribe,
      competitor: {
        summary: 'SaneBlackHole trains future mail to Trash',
        detail:
          'Its feature guide describes moving current and future Inbox mail from a sender to SaneBlackHole for later automatic trashing, rather than confirming a mailing-list opt-out.',
        state: 'limited',
      },
    },
    {
      label: 'Preview and recovery',
      declutrMail: previewAndRecovery,
      competitor: {
        summary: 'Correct by moving and retraining',
        detail:
          'SaneLater can be corrected by moving mail back to Inbox and retraining. A general Activity undo window is not publicly stated in the reviewed pages.',
        state: 'limited',
      },
    },
    {
      label: 'Email-data posture',
      declutrMail: DECLUTR.data,
      competitor: {
        summary: 'Headers for core sorting; optional features can need more',
        detail:
          'SaneBox describes header-based core sorting with exceptions for optional features. Its current feature guide also lists AI summaries and reply drafts; do not read the header-only claim as applying to every feature.',
        state: 'limited',
      },
    },
    {
      label: 'Public starting point',
      declutrMail: DECLUTR.price,
      competitor: {
        summary: 'From $9.49 a month',
        detail:
          'From $9.49 a month or $65 a year for the Snack plan, with a 7-day free trial, per SaneBox’s pricing page.',
        state: 'supported',
      },
    },
  ],
  sources: [
    {
      label: 'SaneBox pricing',
      url: 'https://www.sanebox.com/pricing',
      note: 'Snack plan amounts and the 7-day free trial.',
    },
    {
      label: 'What is a SaneBox feature?',
      url: 'https://www.sanebox.com/help/138-what-is-a-feature',
      note: 'SaneLater, SaneBlackHole, training folders, reminders, and feature-slot semantics.',
    },
    {
      label: 'Getting the most out of SaneLater',
      url: 'https://www.sanebox.com/help/348-getting-the-most-out-of-sanelater',
      note: 'Incoming-mail behavior, initial backlog processing, and retraining.',
    },
    {
      label: 'SaneBox privacy and email content',
      url: 'https://www.sanebox.com/help/412-privacy-and-security-i-don-t-want-sanebox-reading-my-mail',
      note: 'Header-only core features and optional cases requiring limited additional access.',
    },
  ],
};

const leaveMeAlone: ComparisonDefinition = {
  slug: 'leave-me-alone',
  name: 'Leave Me Alone',
  category: 'Subscription control',
  verifiedIso: '2026-10-13',
  title: 'DeclutrMail vs Leave Me Alone',
  description:
    'A source-backed comparison of DeclutrMail and Leave Me Alone for unsubscribe, newsletter rollups, sender cleanup, privacy, providers, and pricing.',
  verdict:
    'Leave Me Alone is purpose-built for subscriptions, Rollups, and Screener across providers. DeclutrMail treats newsletters as one part of a broader Gmail sender-cleanup workflow.',
  indexSummary:
    'Choose between an unsubscribe specialist and a broader Gmail workflow that also includes supported unsubscribe, Keep, Archive, Later, and Delete.',
  primaryUnit: 'Subscription or screening rule',
  providerScope: 'Google, Microsoft, Yahoo, iCloud, AOL, Fastmail, and IMAP',
  publicEntryPoint: '10 unsubscribes free; $19 seven-day pass',
  chooseCompetitor: {
    headline: 'Choose Leave Me Alone for subscriptions',
    points: [
      'Unsubscribing, newsletter Rollups, private addresses, and Screener are the whole job.',
      'You want several scheduled digests for newsletters you still enjoy.',
      'You need Google, Microsoft, Yahoo, iCloud, Fastmail, AOL, or another IMAP mailbox.',
    ],
  },
  chooseDeclutrMail: {
    headline: 'Choose DeclutrMail for all sender types',
    points: [
      'Your clutter includes notifications, receipts, people, and systems—not only mailing lists.',
      'You want Archive, Later, and Delete decisions with impact previews in addition to unsubscribe.',
      'You prefer an Activity history for Gmail changes that can be undone.',
    ],
  },
  rows: [
    {
      label: 'Core approach',
      declutrMail: DECLUTR.focus,
      competitor: {
        summary: 'Subscription cleanup, Rollups, and Screener',
        detail:
          'The service centers on mailing lists, digests, screening, blocklists, and quiet periods.',
        state: 'supported',
      },
    },
    {
      label: 'Mailbox support',
      declutrMail: DECLUTR.providers,
      competitor: {
        summary: 'Google, Microsoft, major providers, and IMAP',
        detail:
          'The official FAQ lists Gmail, Outlook, Yahoo, iCloud, AOL, Fastmail, and other IMAP mailboxes.',
        state: 'supported',
      },
    },
    {
      label: 'Existing-mail cleanup',
      declutrMail: DECLUTR.existingMail,
      competitor: {
        summary: 'Subscription-specific',
        detail:
          'Find and unsubscribe from subscription mail. Rollups move chosen newsletters to a folder; general sender archive/delete is not the published core workflow.',
        state: 'limited',
      },
    },
    {
      label: 'Future-mail automation',
      declutrMail: DECLUTR.futureMail,
      competitor: {
        summary: 'Screener, filters, Rollups, and do-not-disturb',
        detail:
          'Published tools can screen senders, route newsletters, block unwanted mail, and hold mail on a schedule.',
        state: 'supported',
      },
    },
    {
      label: 'Unsubscribe',
      declutrMail: DECLUTR.unsubscribe,
      competitor: {
        summary: 'Core feature',
        detail:
          'The FAQ describes following opt-out links or sending a request from a unique address. Its security page also documents fallback filters when it cannot unsubscribe; sender compliance is not guaranteed.',
        state: 'supported',
      },
    },
    {
      label: 'Preview and recovery',
      declutrMail: previewAndRecovery,
      competitor: {
        summary: 'Unsubscribe is not reversible in the service',
        detail: 'The FAQ says re-subscribing must be done manually at the sender’s website.',
        state: 'not-supported',
      },
    },
    {
      label: 'Email-data posture',
      declutrMail: DECLUTR.data,
      competitor: {
        summary: 'Subscription details; encrypted email content for Rollups',
        detail:
          'The security page describes storing subscription metadata. Rollups fetch, encrypt, and store the email content needed to create the digest.',
        state: 'limited',
      },
    },
    {
      label: 'Public starting point',
      declutrMail: DECLUTR.price,
      competitor: {
        summary: '10 unsubscribes free; $19 seven-day pass',
        detail:
          'The pass includes two accounts and unlimited unsubscribes for seven days. Recurring amounts were dynamically unavailable in the reviewed public snapshot.',
        state: 'limited',
      },
    },
  ],
  sources: [
    {
      label: 'Leave Me Alone FAQ',
      url: 'https://leavemealone.com/faq/',
      note: 'Unsubscribe mechanics, provider support, irreversibility, and service positioning.',
    },
    {
      label: 'Leave Me Alone security',
      url: 'https://leavemealone.com/security/',
      note: 'OAuth scopes and storage for subscriptions, Rollups, and Screener.',
    },
    {
      label: 'Leave Me Alone pricing',
      url: 'https://leavemealone.com/pricing/',
      note: 'Free allowance, seven-day pass, included features, accounts, and refund policy.',
    },
    {
      label: 'Leave Me Alone Rollups',
      url: 'https://leavemealone.com/rollups/',
      note: 'Digest scheduling and newsletter reading workflow.',
    },
  ],
};

/**
 * The one comparison where the decisive difference is not a feature.
 * Unroll.Me publishes its market-research model on its own site, so the
 * funding row is sourced from the vendor, not inferred — and the 2019
 * FTC settlement is cited from the FTC's own release rather than from
 * the press coverage of it. No adjective goes beyond what those two
 * documents say.
 */
const unrollMe: ComparisonDefinition = {
  slug: 'unroll-me',
  name: 'Unroll.Me',
  category: 'Digest and blocking',
  verifiedIso: '2026-10-13',
  title: 'DeclutrMail vs Unroll.Me',
  metaTitle: 'Unroll.Me vs DeclutrMail — Gmail cleanup and privacy',
  description:
    'A source-backed comparison of DeclutrMail and Unroll.Me on Gmail cleanup, blocking, digests, email-data access, the market-research business model and cost.',
  metaDescription:
    'A source-backed comparison: Unroll.Me is free and uses email data for market research; DeclutrMail never fetches or stores full email contents.',
  verdict:
    'Unroll.Me offers free subscription management and describes a market-research business. Its privacy notice also states additional restrictions for Gmail API data. DeclutrMail offers Free and paid plans, does not fetch full message bodies, and previews manual moves; compare the exact data terms for your connection.',
  indexSummary:
    'A free daily digest with published market-research terms, versus a Gmail cleanup workflow with Free and paid plans and no full-body fetching.',
  primaryUnit: 'Subscription sender and daily digest',
  providerScope: 'Gmail documented; other providers not named',
  publicEntryPoint: 'Free sign-up; funded by market research',
  chooseCompetitor: {
    headline: 'Choose Unroll.Me if the digest is the point',
    points: [
      'You want many subscriptions collapsed into one daily digest email rather than decided one by one.',
      'You want free subscription management and have reviewed the data terms that apply to your connection.',
      'You have reviewed the distinction between its panel-data terms and its additional Gmail API restrictions.',
    ],
  },
  chooseDeclutrMail: {
    headline: 'Choose DeclutrMail for its narrower data boundary',
    points: [
      'You want full message bodies and attachments never fetched, with the stored field list published.',
      'You want the count, a sample, and the exact Gmail changes before Archive, Later, or Delete runs.',
      'You want a published commitment not to sell mailbox data or use it for advertising or market research.',
    ],
  },
  rows: [
    {
      label: 'Core approach',
      declutrMail: DECLUTR.focus,
      competitor: {
        summary: 'Keep, Block, Rollup',
        detail:
          'The product page describes blocking unwanted email, keeping the mail you want, and rolling the rest up into a single daily digest.',
        state: 'supported',
      },
    },
    {
      label: 'Mailbox support',
      declutrMail: DECLUTR.providers,
      competitor: {
        summary: 'Gmail documented; other providers not stated by name',
        detail:
          'The product page says it supports major email providers without naming them. The privacy notice documents Gmail sign-in, plus a Google App Password option for accounts outside Google’s restricted-permission rules.',
        state: 'unknown',
      },
    },
    {
      label: 'Existing-mail cleanup',
      declutrMail: DECLUTR.existingMail,
      competitor: {
        summary: 'Rollup collects subscriptions into a digest',
        detail:
          'Chosen subscriptions are gathered into one daily email. Bulk archiving or deleting a sender’s existing backlog is not stated on the reviewed product page.',
        state: 'limited',
      },
    },
    {
      label: 'Future-mail automation',
      declutrMail: DECLUTR.futureMail,
      competitor: {
        summary: 'Core behavior',
        detail:
          'Keep, Block, and Rollup are ongoing per-sender dispositions rather than one-time cleanups.',
        state: 'supported',
      },
    },
    {
      label: 'Unsubscribe',
      declutrMail: DECLUTR.unsubscribe,
      competitor: {
        summary: 'Blocking is the published mechanism',
        detail:
          'The reviewed pages describe blocking unwanted email. Whether an opt-out request is delivered to the sender, or mail is instead handled after it arrives, is not stated.',
        state: 'limited',
      },
    },
    {
      label: 'Preview and recovery',
      declutrMail: previewAndRecovery,
      competitor: {
        summary: 'Not publicly stated',
        detail:
          'A count-and-sample preview before a change, and any undo window afterwards, were not stated on the reviewed product and privacy pages.',
        state: 'unknown',
      },
    },
    {
      label: 'Email-data posture',
      declutrMail: DECLUTR.data,
      competitor: {
        summary: 'Copies of commercial emails; Gmail terms cover bodies and attachments',
        detail:
          'The privacy notice says that connecting an inbox collects copies of and information from commercial email — receipts, confirmations, promotions — and that its Gmail access may read, write, modify, or control message bodies including attachments, headers, and settings to provide the service. It also states this Gmail data is not used to serve advertisements.',
        state: 'limited',
      },
    },
    {
      label: 'How the product is funded',
      declutrMail: DECLUTR.funding,
      competitor: {
        summary: WS3_COPY['ws3.vs.unroll-me.quote.summary'],
        detail: WS3_COPY['ws3.vs.unroll-me.quote.detail'],
        state: 'supported',
      },
    },
    {
      label: 'Disclosure history',
      declutrMail: {
        summary: 'No regulatory action',
        detail:
          'DeclutrMail is a new product with no enforcement history; treat that as absence of a record, not as a track record.',
        state: 'supported',
      },
      competitor: {
        summary: 'FTC settlement finalized December 2019',
        detail:
          'The FTC alleged Unrollme falsely told consumers it would not “touch” their personal emails while sharing users’ e-receipts with its then-parent Slice Technologies for market-research products. The finalized order bars misrepresenting what it collects, uses, stores, or shares, and required deleting affected e-receipts absent express consent.',
        state: 'supported',
      },
    },
    {
      label: 'Public starting point',
      declutrMail: DECLUTR.price,
      competitor: {
        summary: 'Free sign-up; paid tiers not publicly stated',
        detail:
          'The product page offers a free sign-up, and no pricing page or paid plan was published on the reviewed site. The privacy notice describes the market-research business the free service funds.',
        state: 'unknown',
      },
    },
  ],
  sources: [
    {
      label: 'Unroll.Me product page',
      url: 'https://unroll.me/',
      note: 'Keep, Block, Rollup positioning, the single daily digest, free sign-up, and the provider-support claim.',
    },
    {
      label: 'Unroll.Me privacy notice',
      url: 'https://unroll.me/legal/privacy/',
      note: 'Commercial-email collection, selling and sharing panelist data, Gmail restricted-use terms, and account-deletion coupling.',
    },
    {
      label: 'FTC — settlement finalized with Unrollme',
      url: 'https://www.ftc.gov/news-events/news/press-releases/2019/12/ftc-finalizes-settlement-company-misled-consumers-about-how-it-accesses-uses-their-email',
      note: 'The Commission’s own account of the allegations, the e-receipt sharing, and what the final order requires.',
    },
  ],
};

const gmailFilters: ComparisonDefinition = {
  slug: 'gmail-filters',
  name: 'Gmail filters',
  category: 'Native rules',
  verifiedIso: '2026-10-13',
  title: 'DeclutrMail vs Gmail filters',
  description:
    'A source-backed comparison of DeclutrMail and native Gmail filters for sender cleanup, future-mail rules, unsubscribe, preview, recovery, and cost.',
  verdict:
    'Gmail filters are the flexible, no-extra-vendor choice when you already know the search criteria and desired action. DeclutrMail adds a ranked sender inventory, an opinionated decision workflow, previews, and a separate activity record.',
  indexSummary:
    'Choose between native rule-building and a guided sender workflow that shows the affected email before manual changes.',
  primaryUnit: 'Search criteria and rule action',
  providerScope: 'Gmail and Google Workspace',
  publicEntryPoint: 'Included with the Gmail account or Workspace plan',
  chooseCompetitor: {
    headline: 'Choose Gmail filters for native flexibility',
    points: [
      'You do not want to authorize an additional cleanup service.',
      'You are comfortable composing search criteria and maintaining rules in Gmail settings.',
      'You need native actions such as label, archive, delete, star, or forward on matching new mail.',
    ],
  },
  chooseDeclutrMail: {
    headline: 'Choose DeclutrMail for guided decisions',
    points: [
      'You need Gmail’s noisy senders surfaced and ranked before you know which rules to write.',
      'You want plain-language sender outcomes and an impact preview rather than filter plumbing.',
      UNIFORM_UNDO_WINDOW_DAYS === null
        ? 'You value a cleanup history and a plan-based recovery window for Gmail label changes.'
        : `You value a cleanup history and a ${UNIFORM_UNDO_WINDOW_DAYS}-day recovery window for Gmail label changes.`,
    ],
  },
  rows: [
    {
      label: 'Core approach',
      declutrMail: DECLUTR.focus,
      competitor: {
        summary: 'Build a rule from Gmail search criteria',
        detail:
          'Choose conditions, test the search, then select actions for matching incoming mail.',
        state: 'native',
      },
    },
    {
      label: 'Mailbox support',
      declutrMail: DECLUTR.providers,
      competitor: {
        summary: 'Gmail and Google Workspace',
        detail: 'Filters are a native Gmail capability, not a separate cross-provider product.',
        state: 'native',
      },
    },
    {
      label: 'Existing-mail cleanup',
      declutrMail: DECLUTR.existingMail,
      competitor: {
        summary: 'Via Gmail search and bulk actions',
        detail:
          'Native Gmail search can find current matches; filter documentation primarily describes incoming-mail rules.',
        state: 'limited',
      },
    },
    {
      label: 'Future-mail automation',
      declutrMail: DECLUTR.futureMail,
      competitor: {
        summary: 'Core behavior',
        detail:
          'Filters can label, archive, delete, star, or automatically forward matching incoming mail.',
        state: 'native',
      },
    },
    {
      label: 'Unsubscribe',
      declutrMail: DECLUTR.unsubscribe,
      competitor: {
        summary: 'Separate Gmail subscription controls',
        detail:
          'A filter routes mail; it does not itself opt out. Gmail separately offers Unsubscribe and Manage subscriptions.',
        state: 'limited',
      },
    },
    {
      label: 'Preview and recovery',
      declutrMail: previewAndRecovery,
      competitor: {
        summary: 'Test criteria; edit or delete the rule later',
        detail:
          'Google documents previewing matches with Search, but no separate long-term cleanup history.',
        state: 'limited',
      },
    },
    {
      label: 'Email-data posture',
      declutrMail: DECLUTR.data,
      competitor: {
        summary: 'No additional cleanup vendor',
        detail: 'Filtering happens inside the Gmail service that already hosts the mailbox.',
        state: 'native',
      },
    },
    {
      label: 'Public starting point',
      declutrMail: DECLUTR.price,
      competitor: {
        summary: 'Included with Gmail or Google Workspace',
        detail: 'There is no separate Gmail-filter subscription.',
        state: 'native',
      },
    },
  ],
  sources: [
    {
      label: 'Gmail Help — create rules to filter email',
      url: 'https://support.google.com/mail/answer/6579?hl=en',
      note: 'Filter criteria, search preview, actions, editing, deletion, import, and export.',
    },
    {
      label: 'Gmail Help — unsubscribe from an email',
      url: 'https://support.google.com/mail/answer/15433283?hl=en',
      note: 'Native unsubscribe and Manage subscriptions behavior and limitations.',
    },
    {
      label: 'Gmail Help — organize and archive email',
      url: 'https://support.google.com/mail/answer/9259770?hl=en',
      note: 'Native labels, search, snooze, archive, delete, and bulk operations.',
    },
  ],
};

/**
 * The most predictable launch objection, answered on its own page:
 * "Gmail added sender-ranked cleanup — why does this exist?"
 * Concessions first, delta second (launch playbook G2). Claims about
 * Gmail cite its own Help pages only.
 */
const gmailNative: ComparisonDefinition = {
  slug: 'gmail',
  name: 'Gmail’s built-in cleanup',
  category: 'Native tools',
  verifiedIso: '2026-10-13',
  title: 'DeclutrMail vs Gmail’s built-in cleanup',
  metaSubject: 'DeclutrMail vs Gmail cleanup tools',
  description:
    'A source-backed comparison of DeclutrMail and Gmail’s own cleanup tools — Manage subscriptions, bulk search actions, and unsubscribe — for preview, recovery, and control by sender.',
  metaDescription:
    'A source-backed comparison of DeclutrMail and Gmail’s cleanup tools (Manage subscriptions, bulk search, unsubscribe): preview, recovery and control by sender.',
  verdict:
    'Gmail’s built-in cleanup is free, already there, and requires no third-party access — start with it. DeclutrMail adds an exact count and sample before manual changes, a per-sender Activity history with undo windows, and one review flow across every sender.',
  indexSummary:
    'Gmail now lists subscription senders natively; the difference is what you can verify before and after a move.',
  primaryUnit: 'Sender (subscriptions) or search results',
  providerScope: 'Gmail and Google Workspace',
  publicEntryPoint: 'Included with Gmail (Manage subscriptions is gradually rolling out)',
  chooseCompetitor: {
    headline: 'Choose Gmail’s built-in tools when they already cover you',
    points: [
      'You do not want to authorize any additional service against your mailbox.',
      'Your cleanup is mostly unsubscribing from active subscription senders, which Manage subscriptions lists with recent-email counts.',
      'You are comfortable with select-all bulk actions and do not need a record of what moved.',
    ],
  },
  chooseDeclutrMail: {
    headline: 'Choose DeclutrMail to see and verify every move',
    points: [
      'You want the per-sender current count, samples, and the exact Gmail label changes before you confirm — Gmail shows a selection count, not the per-sender picture or the planned changes.',
      'You want a per-sender history of what happened, with an undo window for Archive, Later, and Delete.',
      'You want one ranked queue covering every sender — not only detected subscriptions — with Keep, Archive, Unsubscribe, Later, and Delete in one pass.',
    ],
  },
  rows: [
    {
      label: 'Core approach',
      declutrMail: DECLUTR.focus,
      competitor: {
        summary: 'Native lists and search actions',
        detail:
          'Manage subscriptions lists active subscription senders with recent-email counts and unsubscribe; search plus select-all handles bulk moves.',
        state: 'native',
      },
    },
    {
      label: 'Mailbox support',
      declutrMail: DECLUTR.providers,
      competitor: {
        summary: 'Gmail and Google Workspace',
        detail: 'Built into the mailbox itself; nothing to connect.',
        state: 'native',
      },
    },
    {
      label: 'Existing-mail cleanup',
      declutrMail: DECLUTR.existingMail,
      competitor: {
        summary: 'Search + select-all bulk actions',
        detail:
          'Native search finds current matches, select-all shows the selected-conversation count, and bulk actions move them; there is no per-sender preview of the planned label changes.',
        state: 'native',
      },
    },
    {
      label: 'Future-mail automation',
      declutrMail: DECLUTR.futureMail,
      competitor: {
        summary: 'Via filters, built separately',
        detail:
          'Gmail filters provide custom ongoing routing. Google also says new mail from senders unsubscribed through Manage subscriptions goes to Spam; this is distinct from a filter you create.',
        state: 'limited',
      },
    },
    {
      label: 'Unsubscribe',
      declutrMail: DECLUTR.unsubscribe,
      competitor: {
        summary: 'Native unsubscribe on detected senders',
        detail:
          'Gmail offers unsubscribe on messages and in Manage subscriptions for senders it detects as subscriptions.',
        state: 'native',
      },
    },
    {
      label: 'Preview and recovery',
      declutrMail: previewAndRecovery,
      competitor: {
        summary: 'Native selection and recovery; separate action history not stated',
        detail:
          'Archives stay recoverable in All Mail; deleted mail normally remains in Trash for 30 days unless removed sooner. The reviewed help pages do not describe a separate long-term record and undo deadline for each Archive, Later or Delete.',
        state: 'limited',
      },
    },
    {
      label: 'Email-data posture',
      declutrMail: DECLUTR.data,
      competitor: {
        summary: 'No additional vendor',
        detail: 'Cleanup happens inside the service that already hosts the mailbox.',
        state: 'native',
      },
    },
    {
      label: 'Public starting point',
      declutrMail: DECLUTR.price,
      competitor: {
        summary: 'Included with Gmail',
        detail:
          'No separate purchase; Google notes Manage subscriptions is gradually rolling out and may not be available to every account yet.',
        state: 'native',
      },
    },
  ],
  sources: [
    {
      label: 'Gmail Help — unsubscribe or change subscription preferences',
      url: 'https://support.google.com/mail/answer/15433283?hl=en',
      note: 'Manage subscriptions: active subscription senders listed with unsubscribe.',
    },
    {
      label: 'Gmail Help — organize and archive email',
      url: 'https://support.google.com/mail/answer/9259770?hl=en',
      note: 'Native search, bulk select, archive, delete, and label behavior.',
    },
    {
      label: 'Gmail Help — delete or recover deleted Gmail messages',
      url: 'https://support.google.com/mail/answer/7401?hl=en',
      note: 'Selected-conversation counts on bulk actions; Trash retention (~30 days).',
    },
    {
      label: 'Gmail Help — manage your subscriptions in Gmail',
      url: 'https://support.google.com/mail/answer/15621070?hl=en',
      note: 'Manage subscriptions: recent-email counts, unsubscribe, gradual rollout note.',
    },
    {
      label: 'Gmail Help — create rules to filter your emails',
      url: 'https://support.google.com/mail/answer/6579?hl=en',
      note: 'Filters as the native path for ongoing routing (Future-mail row).',
    },
  ],
};

/**
 * A general-purpose agent, not a cleanup tool — so most cleanup rows are
 * honestly `unknown`. The reviewed Meta pages describe email search and
 * approval-gated sending; they do not describe bulk cleanup, and silence
 * is not a "no". Meta's own statements that Muse data is kept out of its
 * ad systems are carried as Meta states them: the difference this page
 * draws is scope of mailbox access, never an advertising claim Meta
 * explicitly denies.
 */
const metaMuse: ComparisonDefinition = {
  slug: 'meta-muse',
  name: 'Meta Muse',
  category: 'General-purpose AI agent',
  verifiedIso: '2026-10-13',
  title: 'DeclutrMail vs Meta Muse',
  description:
    'A source-backed comparison of DeclutrMail and Meta Muse for Gmail: a narrow cleanup tool that never fetches full message contents versus a general AI agent that can read and send mail.',
  metaDescription:
    'Source-backed: DeclutrMail, a narrow Gmail cleanup tool that never fetches full message contents, vs Meta Muse, a general AI agent that can read and send mail.',
  verdict:
    'Meta Muse is a general-purpose AI agent that can search your mail and, if you allow it, send on your behalf. DeclutrMail does one narrower job — sender-by-sender Gmail cleanup with a preview and an undo record — without fetching full message bodies or attachments.',
  indexSummary:
    'A general AI agent that reads mail to help with anything, versus a Gmail cleanup tool that works without full message contents.',
  primaryUnit: 'Conversation with an agent',
  providerScope: 'Gmail shown as a Connector; other providers not stated',
  publicEntryPoint: 'Free for most uses; paid plan prices not stated in reviewed Meta pages',
  chooseCompetitor: {
    headline: 'Choose Meta Muse for an agent that works across your life',
    points: [
      'You want one assistant across email and other connected services, not a single-purpose tool.',
      'You want help that depends on reading mail — finding a message, or drafting and sending replies with your approval.',
      'You are comfortable with an agent that keeps a memory of what it learns about you, which Meta says you can inspect and reset.',
    ],
  },
  chooseDeclutrMail: {
    headline: WS3_COPY['ws3.vs.meta-muse.cdHeadline'],
    points: [
      'You want to clear senders in bulk and see the exact count and sample before anything moves.',
      'You want a cleanup tool that does not fetch full message bodies or attachments at all.',
      'You want a per-sender record of what changed, with an undo window for Archive, Later, and Delete.',
    ],
  },
  rows: [
    {
      label: 'Core approach',
      declutrMail: DECLUTR.focus,
      competitor: {
        summary: 'General-purpose personal AI agent',
        detail:
          'Meta describes Muse as a personal AI agent that helps with your goals and suggests ideas; email is one of several services it can connect to.',
        state: 'supported',
      },
    },
    {
      label: 'Mailbox support',
      declutrMail: DECLUTR.providers,
      competitor: {
        summary: 'Gmail shown as a Connector',
        detail:
          'The reviewed help page uses Gmail as its example; a full list of supported mail providers is not stated there.',
        state: 'unknown',
      },
    },
    {
      label: 'Existing-mail cleanup',
      declutrMail: DECLUTR.existingMail,
      competitor: {
        summary: 'Bulk cleanup by sender not stated',
        detail:
          'The reviewed Meta pages describe searching email and approval-gated sending. Bulk archive or delete by sender is not stated.',
        state: 'unknown',
      },
    },
    {
      label: 'Future-mail automation',
      declutrMail: DECLUTR.futureMail,
      competitor: {
        summary: 'Mail rules not stated',
        detail: 'Ongoing rules for incoming mail are not stated in the reviewed Meta pages.',
        state: 'unknown',
      },
    },
    {
      label: 'Unsubscribe',
      declutrMail: DECLUTR.unsubscribe,
      competitor: {
        summary: 'Not stated',
        detail: 'An unsubscribe feature is not stated in the reviewed Meta pages.',
        state: 'unknown',
      },
    },
    {
      label: 'Preview and recovery',
      declutrMail: previewAndRecovery,
      competitor: {
        summary: 'Approval before important actions; undo window not stated',
        detail:
          'Meta says that by default Muse will not take many important actions, like sending an email, without your approval, and that many Connectors can be set to retrieve data only. An undo window for mailbox changes is not stated.',
        state: 'limited',
      },
    },
    {
      label: 'Email-data posture',
      declutrMail: DECLUTR.data,
      competitor: {
        summary: 'Can search and read your mail once connected',
        detail:
          'Meta says connecting email lets Muse search it, that you choose whether it reads your mail or can also send, and that it will not download your whole inbox unless you tell it to. Data for connected services is kept in a per-user cloud virtual machine, and Muse may still remember what it learned from items you later delete.',
        state: 'supported',
      },
    },
    {
      label: 'How the product is funded',
      declutrMail: DECLUTR.funding,
      competitor: {
        summary: 'Free tier plus subscriptions; Meta says no ad-system sharing',
        detail:
          'Meta states that Muse does not share your conversations or the data in your virtual machine with Meta ad systems, and that you can choose whether interactions improve its AI models. The Help Center says model improvement is enabled initially and can be turned off in Data controls.',
        state: 'supported',
      },
    },
    {
      label: 'Public starting point',
      declutrMail: DECLUTR.price,
      competitor: {
        summary: 'Free for most uses, rolling out in the US',
        detail:
          'Meta says Muse is free for most of what people need, with subscription plans for more, on iOS, Android, and the web. Plan prices are not stated in the reviewed Meta pages.',
        state: 'unknown',
      },
    },
  ],
  sources: [
    {
      label: 'Meta Newsroom — Introducing Muse',
      url: 'https://about.fb.com/news/2026/09/introducing-muse-personal-ai-agent/',
      note: 'What Muse is, US rollout and platforms, free-plus-subscription model, read-or-send email choice, ad-system statement.',
    },
    {
      label: 'Meta Help Center — How Muse works with Connectors',
      url: 'https://www.meta.com/help/superintelligence/1687253048996149/',
      note: 'Connecting Gmail, email search, no whole-inbox download by default, approval before sending, retrieve-only Connectors.',
    },
    {
      label: 'Meta Help Center — How Muse handles your privacy, safety and security',
      url: 'https://www.meta.com/help/superintelligence/1047255454427887/',
      note: 'Per-user virtual machine, ad-system and model-improvement statements, deletion, reset, and what Muse may still remember.',
    },
  ],
};

/**
 * Typed non-empty so the verification floor below needs no assertion: an
 * empty list would otherwise type as `string` while holding `undefined`,
 * and the hub would render "Last verified Invalid Date" — the worst
 * failure mode for a page whose entire claim is that it was verified.
 */
function verdictFor(slug: ComparisonSlug): string {
  switch (slug) {
    case 'clean-email':
      return WS3_COPY['ws3.vs.clean-email.verdict'];
    case 'trimbox':
      return WS3_COPY['ws3.vs.trimbox.verdict'];
    case 'sanebox':
      return WS3_COPY['ws3.vs.sanebox.verdict'];
    case 'leave-me-alone':
      return WS3_COPY['ws3.vs.leave-me-alone.verdict'];
    case 'unroll-me':
      return WS3_COPY['ws3.vs.unroll-me.verdict'];
    case 'gmail-filters':
      return WS3_COPY['ws3.vs.gmail-filters.verdict'];
    case 'gmail':
      return WS3_COPY['ws3.vs.gmail.verdict'];
    case 'meta-muse':
      return WS3_COPY['ws3.vs.meta-muse.verdict'];
    case 'mailstrom':
      return WS3_COPY['ws3.vs.mailstrom.verdict'];
    case 'inboxpurge':
      return WS3_COPY['ws3.vs.inboxpurge.verdict'];
    case 'mailmop':
      return WS3_COPY['ws3.vs.mailmop.verdict'];
    case 'cleanfox':
      return WS3_COPY['ws3.vs.cleanfox.verdict'];
    case 'inbox-zapper':
      return WS3_COPY['ws3.vs.inbox-zapper.verdict'];
    case 'chuck':
      return WS3_COPY['ws3.vs.chuck.verdict'];
    default: {
      const neverSlug: never = slug;
      return neverSlug;
    }
  }
}

const COMPARISON_LIST: readonly ComparisonDefinition[] = [
  cleanEmail,
  trimbox,
  sanebox,
  leaveMeAlone,
  unrollMe,
  gmailFilters,
  gmailNative,
  metaMuse,
  ...buildLaunchComparisons({ ...DECLUTR, recovery: previewAndRecovery }),
].map((comparison) => ({ ...comparison, verdict: verdictFor(comparison.slug) }));

export const COMPARISONS = COMPARISON_LIST as unknown as readonly [
  ComparisonDefinition,
  ...ComparisonDefinition[],
];

/**
 * The oldest per-page verification date. The hub covers every page at
 * once, so it must claim the weakest of them, not the freshest.
 */
export const COMPARISONS_VERIFIED_FLOOR_ISO = COMPARISONS.reduce(
  (oldest, comparison) => (comparison.verifiedIso < oldest ? comparison.verifiedIso : oldest),
  COMPARISONS[0].verifiedIso,
);

export function comparisonBySlug(slug: string): ComparisonDefinition | undefined {
  return COMPARISONS.find((comparison) => comparison.slug === slug);
}

/**
 * Tools people search for ALTERNATIVES to.
 *
 * Excludes `gmail` and `gmail-filters` deliberately. "Gmail
 * alternatives" is a different search entirely — someone looking to
 * leave Gmail as a mail provider, not to add a cleanup tool to it.
 * Publishing that page would rank for an intent this product cannot
 * serve, which is worse than not ranking at all.
 *
 * Excludes `meta-muse` for the same reason: "Meta Muse alternatives" is
 * a search for another general AI agent, not for a cleanup tool.
 */
export const ALTERNATIVES_SLUGS = [
  'clean-email',
  'unroll-me',
  'sanebox',
  'leave-me-alone',
  'trimbox',
  'mailstrom',
  'inboxpurge',
  'mailmop',
  'cleanfox',
  'inbox-zapper',
  'chuck',
] as const satisfies readonly ComparisonSlug[];

export type AlternativesSlug = (typeof ALTERNATIVES_SLUGS)[number];

/** One rival on an alternatives page — the tool, and what it is for. */
export interface AlternativeEntry {
  readonly slug: ComparisonSlug;
  readonly name: string;
  readonly category: string;
  readonly primaryUnit: string;
  readonly providerScope: string;
  readonly publicEntryPoint: string;
  /** Why someone would pick THIS one, in its own comparison's words. */
  readonly headline: string;
  readonly points: readonly string[];
}

export interface AlternativesPage {
  readonly slug: AlternativesSlug;
  readonly subject: ComparisonDefinition;
  /** Every other tool we have source-backed facts for. */
  readonly alternatives: readonly AlternativeEntry[];
  /** The oldest verification date across everything shown. */
  readonly verifiedIso: string;
}

/**
 * An "X alternatives" page, assembled from the 1v1 pages.
 *
 * WHAT MAKES THIS HONEST. The obvious version of this page ranks the
 * publisher first — that is what the roundups currently winning these
 * queries do, including one that titles itself an honest comparison and
 * then places its own product at number one. This page does not rank at
 * all. It lists what each alternative is FOR, using that tool's own
 * `chooseCompetitor` copy, and keeps a "when to stay" section for the
 * subject so the page is useful to a reader who should not switch.
 *
 * DeclutrMail appears as one entry among several, not as the answer.
 *
 * Every fact is a reference into an existing `ComparisonDefinition`, so
 * nothing here can drift from `/vs/<slug>` and nothing new needs
 * sourcing. `verifiedIso` is the OLDEST date among the pages shown,
 * matching the rule `/compare` already follows: a page covering several
 * sources is only as fresh as its weakest.
 */
export function alternativesFor(slug: string): AlternativesPage | undefined {
  const subject = COMPARISONS.find((comparison) => comparison.slug === slug);
  if (!subject || !ALTERNATIVES_SLUGS.includes(slug as AlternativesSlug)) return undefined;

  const alternatives = COMPARISONS.filter((comparison) => comparison.slug !== subject.slug).map(
    (comparison) => ({
      slug: comparison.slug,
      name: comparison.name,
      category: comparison.category,
      primaryUnit: comparison.primaryUnit,
      providerScope: comparison.providerScope,
      publicEntryPoint: comparison.publicEntryPoint,
      headline: comparison.chooseCompetitor.headline,
      points: comparison.chooseCompetitor.points,
    }),
  );

  const verifiedIso = [subject, ...COMPARISONS].reduce(
    (oldest, comparison) => (comparison.verifiedIso < oldest ? comparison.verifiedIso : oldest),
    subject.verifiedIso,
  );

  return { slug: subject.slug as AlternativesSlug, subject, alternatives, verifiedIso };
}

/**
 * One dimension of the multi-way matrix on `/compare`: DeclutrMail's cell
 * once, and each competitor's cell beside it.
 */
export interface RoundupDimension {
  readonly label: string;
  readonly declutrMail: ComparisonCell;
  /** Absent when a 1v1 page does not compare on this dimension. */
  readonly competitors: readonly (readonly [ComparisonSlug, ComparisonCell | undefined])[];
}

/**
 * The multi-way view, PIVOTED from the 1v1 pages rather than restated.
 *
 * Every cell here is the same object the `/vs/<slug>` page renders, so a
 * fact cannot say one thing head-to-head and another in the matrix, and
 * the matrix inherits each page's sources and `verifiedIso` for free.
 * Nothing new is asserted; only the axis changes.
 *
 * DeclutrMail's own column is safe to collapse because the 1v1 pages
 * already share it — every `declutrMail` cell is a reference into the
 * `DECLUTR` constant above, not per-page prose. `comparison-data.test.ts`
 * pins that, so a future page that hand-writes its own DeclutrMail cell
 * fails rather than silently disagreeing with this table.
 *
 * A dimension is included when at least two comparisons carry it, and a
 * competitor that does not compare on it renders as an explicit gap —
 * never as an implied "no". Same rule the 1v1 pages follow for `unknown`.
 */
export const ROUNDUP_DIMENSIONS: readonly RoundupDimension[] = (() => {
  const order: string[] = [];
  for (const comparison of COMPARISONS) {
    for (const row of comparison.rows) {
      if (!order.includes(row.label)) order.push(row.label);
    }
  }

  const dimensions: RoundupDimension[] = [];
  for (const label of order) {
    const carriers = COMPARISONS.filter((comparison) =>
      comparison.rows.some((row) => row.label === label),
    );
    const declutrMail = carriers[0]?.rows.find((row) => row.label === label)?.declutrMail;
    if (!declutrMail || carriers.length < 2) continue;

    dimensions.push({
      label,
      declutrMail,
      competitors: COMPARISONS.map(
        (comparison) =>
          [
            comparison.slug,
            comparison.rows.find((row) => row.label === label)?.competitor,
          ] as const,
      ),
    });
  }
  return dimensions;
})();
