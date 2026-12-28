import { z } from 'zod';
import type { AppContext } from './context.js';
import { promptWith, runAgentJob } from './jobs.js';

// Keeps personal matters out of 1:1 briefs, and contact and identity details out of Slack summaries.

export const REMOVED = '[removed]';

/** Leave, health and family matters. A sentence that mentions one is removed whole. */
const PERSONAL = [
  /\b(sick|medical|maternity|paternity|parental|adoption|bereavement|compassionate|family|carer'?s?|stress|annual|unpaid)[ -]leave\b/i,
  /\b(on|taking|took|takes|requested|back from|returning from) leave\b/i,
  /\b(sick day|sick note|off sick|called in sick|feeling (sick|ill|unwell)|time off|pto|day off|days off)\b/i,
  /\b(hospital\w*|surgery|doctor'?s?|chemotherapy|cancer|pregnan\w*|miscarriage|therapist|counsell?ing|diagnosed with|medication|illness|disabilit(y|ies)|mental health|burn(ed|t)?[ -]?out|depression|anxiety|panic attacks?)\b/i,
  /\b(divorc\w*|funeral|passed away|custody|childcare|bereave\w*|marriage|wedding)\b/i,
  /\b(his|her|their|my) (health|wife|husband|partner|spouse|child|children|kids?|son|daughter|mother|father|mum|mom|dad|parents?)\b/i,
];

/** Contact details and identity or payment numbers. Only the match is removed. */
const IDENTIFIERS = [
  /[\w.+-]+@[\w-]+(\.[\w-]+)+/g,
  /(?<![\w.-])\+\d[\d ()-]{7,16}\d(?![\w.-])/g,
  /(?<![\w.-])\(?\d{3}\)?[ -]\d{3}[ -]\d{4}(?![\w.-])/g,
  /(?<![\w.-])\d{4}([ -]?)\d{4}\1\d{4}\1\d{1,7}(?![\w.-])/g,
  /(?<![\w.-])\d{3}-\d{2}-\d{4}(?![\w.-])/g,
  /(?<![\w.-])\d{4}[ -]\d{4}[ -]\d{4}(?![\w.-])/g,
  /\b[A-Z]{5}\d{4}[A-Z]\b/g,
];

export const redactIdentifiers = (text: string): string => IDENTIFIERS.reduce((t, re) => t.replace(re, REMOVED), text);

/** The deterministic pass for briefs: identifiers, and every sentence about leave, health or family. */
export const redactPersonal = (text: string): string =>
  redactIdentifiers(text)
    .split(/(?<=[.!?;])\s+|\n/)
    .map((s) => (PERSONAL.some((re) => re.test(s)) ? REMOVED : s))
    .join(' ')
    .replace(/\[removed\]( \[removed\])+/g, REMOVED);

export const isRedactedAway = (text: string): boolean => !text.replaceAll(REMOVED, '').trim();

const SpansSchema = z.object({ remove: z.array(z.object({ n: z.number().int(), quote: z.string().min(1) })) });

/**
 * Both passes over a list of texts, in order: patterns first, then a Claude run that names what the
 * patterns missed. Claude only points at text and the code removes it, so it can't rewrite a signal.
 * A failed run throws, so nothing goes on unchecked.
 */
export async function redactTexts(ctx: AppContext, texts: readonly string[]): Promise<string[]> {
  const out = texts.map(redactPersonal);
  if (out.every(isRedactedAway)) return out;
  const { data } = await runAgentJob(ctx, {
    kind: 'redact',
    agent: 'personal-redactor',
    prompt: promptWith(
      `Each line below is one numbered text about someone's work. Find anything personal: leave and its reasons, health, family, private life, contact details or identity numbers.
Return {"remove": [{"n": line number, "quote": "<words copied exactly from that line>"}]}, or {"remove": []} when there is nothing. Quote the whole sentence or clause that would reveal it. Never quote ordinary work, such as a ticket about a leave-request feature or a service health check.`,
      { texts: out.map((t, n) => `${n + 1}. ${t.replace(/\s*\n\s*/g, ' ')}`).join('\n') },
    ),
    schema: SpansSchema,
    // The answer quotes the very text being removed, so nothing of this run is kept.
    ephemeral: true,
  });
  for (const { n, quote } of data.remove) {
    const text = out[n - 1];
    if (text === undefined) continue;
    const flat = text.replace(/\s*\n\s*/g, ' ');
    // A quote that isn't in the text can't be located; drop the whole text rather than let it through.
    out[n - 1] = flat.includes(quote) ? flat.replaceAll(quote, REMOVED) : REMOVED;
  }
  return out;
}
