// The dojo_report tool can never post: it has no send phase and no network effect, and while
// every agent holds it by default its schema is never loaded into the cached prefix.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { toolDefinitions } from '../definitions.js';
import { handlerFor } from '../handlers.js';
import { TOOL_CATEGORIES } from '../../../tools/categories.js';
import { MOST_RESTRICTIVE_GRANTS } from '@dojo/shared';

const DEF = toolDefinitions.find(d => d.name === 'dojo_report');

describe('the tool exists, is default-granted, and rides load_tool_docs', () => {
  it('is declared, has a handler, and only raise, the last tool, comes after it (append-only)', () => {
    expect(DEF).toBeDefined();
    expect(handlerFor('dojo_report')).toBeTypeOf('function');
    expect(toolDefinitions.slice(-2).map(d => d.name)).toEqual(['dojo_report', 'raise']);
  });

  it('sits in a category every agent already holds, so it needs no new grant', () => {
    const labels = TOOL_CATEGORIES.filter(c => c.tools.includes('dojo_report')).map(c => c.label);
    expect(labels).toEqual(['Meta']);
    expect(MOST_RESTRICTIVE_GRANTS.tools.categories).toContain('Meta');
  });

  it('is NOT always-loaded — its schema must not widen every agent cached prefix', async () => {
    const { DEFAULT_ALWAYS_LOADED_TOOLS } = await import('../../../tools/tool-docs.js');
    expect(DEFAULT_ALWAYS_LOADED_TOOLS).not.toContain('dojo_report');
  });

  it('declares no key inside input_schema beyond JSON Schema', () => {
    const keys = Object.keys(DEF!.input_schema);
    expect(keys.sort()).toEqual(['properties', 'required', 'type']);
  });
});

describe('the tool cannot post, structurally', () => {
  it('offers no phase that sends anything', () => {
    const phases = (DEF!.input_schema.properties as Record<string, { enum?: string[] }>).phase.enum;
    expect(phases).toEqual(['gather', 'draft', 'submit']);
    expect(phases).not.toContain('post');
  });

  it('tells the agent in its own description that it cannot send', () => {
    expect(DEF!.description).toContain('YOU CANNOT SEND ANYTHING');
  });

  // The description is the only copy that reaches production, so each load-bearing sentence is pinned.
  it('carries the MAY-NOT-CONTAIN rule into production, because the description IS the safeguard', () => {
    const LOAD_BEARING: readonly [string, string][] = [
      ['the rule is addressed to the brief', 'WHAT YOUR BRIEF MAY CONTAIN'],
      ['...and says WHY, which is the part that generalises', 'because this becomes a PUBLIC page'],
      ['no conversation quotes', 'quotes from the conversation'],
      ['nothing the user wrote', 'anything the user wrote'],
      ['no names, no addresses', 'anyone\'s name or address'],
      ['no file contents', 'file contents'],
      ['no file paths', 'file paths'],
      ['no credentials', 'credentials'],
      ['the positive instruction that makes the refusals actionable', 'Describe the SHAPE'],
      ['...and its complement', 'never the content'],
      ['the attachment is not the agent\'s to write', 'cannot add to it'],
    ];
    for (const [why, sentence] of LOAD_BEARING) {
      expect(
        DEF!.description,
        `the shipped tool description no longer says: ${sentence} (${why}). This paragraph is `
        + 'the ONLY thing standing between the agent and a public page besides the owner\'s own '
        + 'eyes — the scrubber runs upstream of the agent, not at the exit. If it is being '
        + 'reworded, keep every sentence above and update this list deliberately.',
      ).toContain(sentence);
    }
  });

  it('declares one effect and it is the LOCAL bundle, not a network send', () => {
    expect(DEF!.effects).toEqual([
      { kind: 'fs_write', from: 'fixed:the local report bundle under ~/.dojo/reports' },
    ]);
    expect(DEF!.effects.some(e => e.kind === 'net' || e.kind === 'send')).toBe(false);
  });
});

// Production serves the description and the dev box serves this .md, so the trigger sentences must be in both.
const overrideDoc = (): string =>
  fs.readFileSync(path.join(__dirname, '..', '..', '..', 'tools', 'docs', 'dojo_report.md'), 'utf8');
const TRIGGER_CUES: readonly [string, string][] = [
  ['what it is, in the user\'s own terms, first', 'THE PEOPLE WHO BUILD THE DOJO TO KNOW ABOUT A PROBLEM WITH THE DOJO ITSELF'],
  ['...and that no other tool does it', 'it is the only tool that does it'],
  ['the cue instruction itself', 'REACH FOR IT WHEN THE USER'],
  ['the list is OPEN-ENDED and says so', 'EXAMPLES, NOT A PATTERN TO MATCH'],
  ['...and says so a second time, after the list', 'The list does not end there and is not meant to'],
  ['the owner\'s own designed phrase, the one the live run missed', 'let\'s get this fixed in the Dojo'],
  ['owner phrasing 2', 'can we let DOJO know about this?'],
  ['owner phrasing 3', 'can we get that fixed?'],
  ['owner phrasing 4', 'report this problem'],
  ['the family: the devs', 'tell the Dojo devs'],
  ['the family: report', 'can we report this'],
  ['the family: bug', 'submit a bug'],
  ['the family: broken', 'let them know this is broken'],
  ['the family: issue', 'file an issue'],
  ['the family: platform', 'this is a platform problem'],
  ['SENSE over phrase — the instruction that generalises past the list', 'if the SENSE of what they said is'],
  ['...stated as a prohibition too, because a floor model waits for the magic word', 'Do not wait for a particular phrase'],
];
const TRIGGER_DISCRIMINATOR: readonly [string, string][] = [
  ['the discriminator, as a heading the model cannot skim past', 'THIS IS ABOUT THE PLATFORM, NOT ABOUT YOUR SITUATION'],
  ['what the platform IS, so "platform" is not an abstraction', 'the engine, the tools, the dashboard'],
  ['the wrong branches are named as wrong', 'THE WRONG BRANCHES'],
  ['...branch 1 of the live run: it investigated its own grants', 'investigating your own grants or permissions'],
  ['...branch 2 of the live run: it delegated to a peer to ask for a permission', 'delegating to another agent or asking a peer for help'],
  ['...and the near-miss branch: fixing the situation instead of reporting it', 'fixing the user\'s immediate situation instead of reporting it'],
  ['the positive resolution, so the paragraph is not purely a list of refusals', 'none of those is the answer and this tool is'],
  ['the grant fact that kills the permission hunt at the root (D5)', 'there is nothing to request and nobody to ask'],
];
const AMBIGUITY_DOOR: readonly [string, string][] = [
  ['the door is opened explicitly, and closed again with "then act"', 'IF YOU ARE NOT SURE THAT IS WHAT THEY MEANT, ASK'],
  ['the exact question is MODELLED, not described', 'Do you want me to file this as a problem report to the Dojo\'s developers?'],
  ['asking is cheap', 'Asking costs one sentence'],
  ['...and a wrong silent branch is expensive, which is the asymmetry that decides it', 'Guessing silently costs the whole turn'],
  ['one question, then act — never a loop of clarifications', 'Ask once, take the answer, act on it'],
  ['...and not a shield for stalling on words that are already plain', 'do not ask at all when their words already say it plainly'],
];

describe('the agent can tell that the user just asked for THIS tool (T8)', () => {
  const surfaces = (): [string, string][] => [
    ['the shipped tool description (definitions.ts — the only copy production reads)', DEF!.description],
    ['the dev-box override doc (tools/docs/dojo_report.md — what every behavioural run reads)', overrideDoc()],
  ];

  it('leads with what the user wants and carries the OPEN-ENDED cue list, on both surfaces', () => {
    for (const [surface, text] of surfaces()) {
      for (const [why, sentence] of TRIGGER_CUES) {
        expect(
          text,
          `${surface} no longer says: ${sentence} (${why}). T8 measured a staged agent missing this `
          + 'tool on the owner\'s own phrase; these sentences are the fix and there is no other '
          + 'mechanism behind them — the tool index in the system prompt lists the NAME only. If '
          + 'the wording is being revised, keep every sentence and update this list deliberately.',
        ).toContain(sentence);
      }
    }
  });

  it('names the wrong branches the live run actually took, on both surfaces', () => {
    for (const [surface, text] of surfaces()) {
      for (const [why, sentence] of TRIGGER_DISCRIMINATOR) {
        expect(
          text,
          `${surface} no longer says: ${sentence} (${why}). This is the discriminator that would `
          + 'have saved the T8 run: the tool is for a problem with the PLATFORM, and a grant hunt '
          + 'or a hand-off to a peer is the wrong branch when the user\'s words point at reporting.',
        ).toContain(sentence);
      }
    }
  });

  it('offers the one-line clarifying question rather than a silent guess, on both surfaces', () => {
    for (const [surface, text] of surfaces()) {
      for (const [why, sentence] of AMBIGUITY_DOOR) {
        expect(
          text,
          `${surface} no longer says: ${sentence} (${why}). The ambiguity door is the owner\'s own `
          + 'suggestion and it is guidance, not machinery: OR2 keeps the engine out of judging what '
          + 'the user meant, so if this sentence goes, nothing else asks.',
        ).toContain(sentence);
      }
    }
  });

  it('keeps the trigger BEHIND the cache breakpoint: the description may grow, the prefix may not', () => {
    expect(DEF!.description.length).toBeGreaterThan(2000);
    for (const name of ['dojo_report']) {
      expect(TOOL_CATEGORIES.find(c => c.tools.includes(name))!.label).toBe('Meta');
    }
  });
});
