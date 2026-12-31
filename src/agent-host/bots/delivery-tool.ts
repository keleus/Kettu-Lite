import type { Tool } from '@modelcontextprotocol/sdk/types.js'
import { REPORT_DELIVERY } from './delivery'

export const botDeliveryTool = {
  name: REPORT_DELIVERY,
  title: 'Report a change ready to deliver',
  description:
    "For a Bot's work session that changed code in its own worktree. Call it once the checks " +
    'pass, and again each time a delivery step moves. Kettu shows the delivery card in the chat ' +
    'that handed the work out; its answer says what to do next, such as leaving the change in ' +
    'the worktree when the role file says nothing about delivering this project.',
  inputSchema: {
    type: 'object',
    properties: {
      summary: { type: 'string', description: 'One line describing the change and its effect.' },
      checks: {
        type: 'array',
        description: 'Only checks actually run, with their results. Omit unknown counts and times.',
        items: {
          type: 'object',
          properties: {
            name: { type: 'string', description: 'Short name, such as "Type check".' },
            ok: { type: 'boolean' },
            count: {
              type: 'integer',
              minimum: 1,
              description: 'How many it ran, such as tests.',
            },
          },
          required: ['name', 'ok'],
          additionalProperties: false,
        },
      },
      checks_seconds: { type: 'number', minimum: 0, description: 'How long the checks took.' },
      review_by: {
        type: 'string',
        enum: ['parent', 'bot', 'user'],
        description:
          'For a change ready for merge review, use parent (or bot) to send the card to the dispatching ' +
          'Bot without asking the user, or user if human review is required. Works with ' +
          'rule null and no steps. Omit for normal delivery. Never authorizes a merge.',
      },
      rule: {
        type: ['string', 'null'],
        description:
          'ONLY for git delivery workflow instructions in ROLE.md (such as auto-push, opening ' +
          'a PR, or specific merge commands, paired with matching steps). MUST be null if ' +
          'ROLE.md only describes tests, builds, lint, or reviews, asks to wait for manual ' +
          'user merge, or if the task prompt says not to push or merge.',
      },
      steps: {
        type: 'array',
        description:
          'The automated git delivery steps (push, pr, ci, merge) the rule asks for, in order, ' +
          'each with its state now. Leave empty when rule is null unless reporting completed follow-up steps.',
        items: {
          type: 'object',
          properties: {
            kind: { type: 'string', enum: ['push', 'pr', 'ci', 'merge'] },
            state: { type: 'string', enum: ['todo', 'running', 'done', 'failed'] },
            pr: { type: 'integer', minimum: 1, description: 'The pull request number (pr).' },
            passed: { type: 'integer', minimum: 0, description: 'Checks passed so far (ci).' },
            total: { type: 'integer', minimum: 1, description: 'All checks (ci).' },
            into: { type: 'string', description: 'The branch merged into (merge).' },
          },
          required: ['kind', 'state'],
          additionalProperties: false,
        },
      },
    },
    required: ['summary'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
} satisfies Tool

/** Ordinary sessions share the delivery format, without Bot workflow or merge controls. */
export function sessionReviewTool(child: boolean | null): Tool {
  const { summary, checks, checks_seconds, steps } = botDeliveryTool.inputSchema.properties
  return {
    name: REPORT_DELIVERY,
    title: 'Request a merge review',
    description:
      (child === null
        ? 'Request a merge review from the dispatching parent in a child session, or a named local agent in a main session.'
        : child
          ? 'Use review_by "parent" to attach a merge review card to the completion report for the dispatching session. Leave a review summary in your final reply.'
          : 'When asked to get a separate review, use review_by "agent" and reviewer_session_id to request a merge review from an existing local agent session.') +
      ' Use "user" only for an explicit human decision in Inbox. Give routine completion reports in the reply. A review does not authorize pushing or merging.',
    inputSchema: {
      type: 'object',
      properties: {
        summary,
        checks,
        checks_seconds,
        steps: {
          ...steps,
          description: 'Optional delivery steps already taken, including the PR number if open.',
        },
        review_by: {
          type: 'string',
          enum:
            child === null
              ? ['parent', 'agent', 'user']
              : child
                ? ['parent', 'user']
                : ['agent', 'user'],
        },
        ...(child
          ? {}
          : {
              reviewer_session_id: {
                type: 'string',
                description: 'Required only for agent. Use a local session ID from list_sessions.',
              },
            }),
      },
      required: ['summary', 'review_by'],
      additionalProperties: false,
    },
    annotations: botDeliveryTool.annotations,
  }
}
