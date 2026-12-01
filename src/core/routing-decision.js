'use strict';
/**
 * routing-decision.js
 * ---------------------------------------------------------------------------
 * Tier classification (L0..L5), topology selection and the coordination
 * budget gate.
 *
 * The classifier is a PURE FUNCTION. It contains no LLM call and no I/O:
 * the same capsule always yields the same tier, and every decision can be
 * asserted in a test. A human may OVERRIDE the tier, but the override is
 * recorded in the envelope and is auditable.
 *
 * The 15% rule ("interaction and decision time should never exceed 15% of
 * the estimated execution time") is enforced mechanically, not by taste.
 * See PLAN_MULTIAGENT_LOOP.md §3.2.1 and §3.2.2.
 */

const TIERS = ['L0', 'L1', 'L2', 'L3', 'L4', 'L5'];

/** The coordination overhead budget, as a fraction of predicted execution time. */
const COORDINATION_BUDGET_RATIO = 0.15;

/** Conservative per-turn cost when no observation exists. */
const DEFAULT_PER_TURN_MINUTES = 8;

/**
 * Conservative per-turn cost for a dual-control round.
 *
 * A dual-control round is a short proposal/critique exchange between one
 * writing agent and one read-only critic - not a full seat discussion.
 * The roundtable constant above is calibrated for a heterogeneous seat
 * round; using it for dual control would make every short task
 * unaffordable and would collapse the whole ladder to L2.
 */
const DEFAULT_DUAL_TURN_MINUTES = 2;

/** Maximum seats a roundtable may have. */
const MAX_SEATS = 5;

/** Maximum rounds a roundtable may run. */
const MAX_ROUNDS = 3;

/** Maximum rounds a dual-control topology may run. */
const MAX_DUAL_ROUNDS = 2;

/** Default rounds for a dual-control topology. */
const DEFAULT_DUAL_ROUNDS = 1;

/**
 * The conservative per-turn cost for a tier when no observation exists.
 *
 * @param {string} tier
 * @returns {number}
 */
function defaultPerTurnMinutes(tier) {
  return tier === 'L3' ? DEFAULT_DUAL_TURN_MINUTES : DEFAULT_PER_TURN_MINUTES;
}

/**
 * Classify a capsule into a tier.
 *
 * Inputs are all mechanical facts present in the capsule:
 *   deterministic     - the rule is 100% formalizable, no semantic work
 *   knownPaths        - every target path is known up front
 *   uncertainty       - number of open questions
 *   irreversible      - the action cannot be undone
 *   scopeSize         - number of distinct modules touched
 *   singleFile        - exactly one file is touched
 *
 * @param {object} capsule
 * @returns {{tier:string, reasons:string[], predictedMinutes:number,
 *            fallback:boolean}}
 */
function classify(capsule) {
  const c = capsule || {};
  const reasons = [];
  const uncertainty = Number.isInteger(c.uncertainty) ? c.uncertainty : 0;
  const scopeSize = Number.isInteger(c.scopeSize) ? c.scopeSize : 0;
  const knownPaths = c.knownPaths !== false;
  const deterministic = c.deterministic === true;
  const irreversible = c.irreversible === true;
  const singleFile = c.singleFile === true || scopeSize === 1;

  if (deterministic) {
    reasons.push('deterministic rule: no semantic understanding required');
    return finish('L0', reasons, c, false);
  }

  if (knownPaths && singleFile && uncertainty <= 1) {
    reasons.push('single file with known paths and at most one open question');
    return finish('L1', reasons, c, false);
  }

  if (knownPaths && scopeSize > 1 && scopeSize <= 2 && uncertainty <= 2) {
    reasons.push('same module, known paths, at most two open questions');
    return finish('L2', reasons, c, false);
  }

  if (irreversible || uncertainty >= 3 || scopeSize > 2) {
    reasons.push('cross-module, irreversible, or at least three open questions');
    return finish('L3', reasons, c, false);
  }

  // Highly open work (unknown paths) lands on L4, subject to the 15%
  // coordination budget check in `route`.
  if (!knownPaths) {
    reasons.push('highly open work: candidate for a roundtable');
    return finish('L4', reasons, c, false);
  }

  // Insufficient information (e.g. empty capsule / unspecified scope) falls
  // back conservatively to L2 rather than escalating to a roundtable.
  return finish('L2', reasons, c, true);
}

/**
 * Build the tier result, applying the conservative fallback.
 *
 * Classification never fails. When the capsule is too thin to judge, the
 * worst case is L2 and the fallback is recorded.
 */
function finish(tier, reasons, capsule, fallback) {
  const predicted = predictMinutes(capsule);
  if (fallback) reasons.push('conservative fallback: insufficient information');
  return { tier, reasons, predictedMinutes: predicted, fallback };
}

/**
 * Predict the execution duration in minutes.
 *
 * Uses the capsule's own estimate when present; otherwise derives a
 * conservative estimate from scope size and uncertainty.
 */
function predictMinutes(capsule) {
  const c = capsule || {};
  if (Number.isInteger(c.predictedMinutes) && c.predictedMinutes > 0) {
    return Math.min(1440, Math.max(1, c.predictedMinutes));
  }
  const scopeSize = Number.isInteger(c.scopeSize) ? c.scopeSize : 1;
  const uncertainty = Number.isInteger(c.uncertainty) ? c.uncertainty : 0;
  return Math.min(1440, Math.max(5, 15 + scopeSize * 10 + uncertainty * 5));
}

/**
 * The topology for a tier.
 *
 * @param {object} capsule
 * @param {string} tier
 * @returns {{kind:string, rounds:number, seats:number, requiresApproval:boolean}}
 */
function topologyFor(capsule, tier) {
  const c = capsule || {};
  switch (tier) {
    case 'L0':
      return { kind: 'script', rounds: 0, seats: 0, requiresApproval: false };
    case 'L1':
    case 'L2':
      return { kind: 'dag', rounds: 0, seats: 0, requiresApproval: false };
    case 'L3':
      return {
        kind: 'dual_control',
        rounds: Math.min(MAX_DUAL_ROUNDS, Number.isInteger(c.rounds) ? c.rounds : DEFAULT_DUAL_ROUNDS),
        seats: 2,
        requiresApproval: false
      };
    case 'L4':
      return {
        kind: 'roundtable',
        rounds: Math.min(MAX_ROUNDS, Number.isInteger(c.rounds) ? c.rounds : MAX_ROUNDS),
        seats: Math.min(MAX_SEATS, Number.isInteger(c.seats) ? c.seats : 3),
        requiresApproval: true
      };
    case 'L5':
      return { kind: 'escalation', rounds: 0, seats: 0, requiresApproval: true };
    default:
      return { kind: 'dag', rounds: 0, seats: 0, requiresApproval: false };
  }
}

/**
 * The coordination budget gate.
 *
 * budgetMinutes = 0.15 * predictedExecutionMinutes
 * actualEstimate = seats * rounds * perTurnMinutes + synthesisMinutes
 *
 * When the estimate exceeds the budget the task is downgraded, not failed.
 *
 * @param {string} tier
 * @param {number} predictedMinutes
 * @param {object} options {seats, rounds, perTurnMinutes, synthesisMinutes}
 * @returns {{budgetMinutes:number, actualEstimate:number, ok:boolean,
 *            reason:string, perTurnMinutesSource:string}}
 */
function coordinationBudget(tier, predictedMinutes, options = {}) {
  const predicted = Number.isFinite(predictedMinutes) && predictedMinutes > 0 ? predictedMinutes : 1;
  const budgetMinutes = COORDINATION_BUDGET_RATIO * predicted;

  const seats = Number.isInteger(options.seats) ? options.seats : 0;
  const rounds = Number.isInteger(options.rounds) ? options.rounds : 0;
  const hasObservation = Number.isFinite(options.perTurnMinutes) && options.perTurnMinutes > 0;
  const perTurnMinutes = hasObservation ? options.perTurnMinutes : defaultPerTurnMinutes(tier);
  const perTurnMinutesSource = hasObservation ? 'OBSERVED' : 'DEFAULT';
  const synthesisMinutes = Number.isFinite(options.synthesisMinutes) ? options.synthesisMinutes : 0;

  const actualEstimate = seats * rounds * perTurnMinutes + synthesisMinutes;
  const ok = actualEstimate <= budgetMinutes;

  let reason;
  if (seats === 0 || rounds === 0) {
    reason = 'NO_COORDINATION_REQUIRED';
  } else if (ok) {
    reason = 'COORDINATION_WITHIN_BUDGET';
  } else {
    reason = 'COORDINATION_EXCEEDS_BUDGET';
  }

  return {
    budgetMinutes,
    actualEstimate,
    ok,
    reason,
    perTurnMinutes,
    perTurnMinutesSource,
    tier
  };
}

/**
 * The full routing decision.
 *
 * @param {object} envelope   a V4 envelope (or a capsule-shaped object)
 * @param {object} options    {registry, facts, perTurnMinutes, tierOverride,
 *                             roundtableApproved}
 * @returns {{carrier:string, model:object, tier:string, topology:object,
 *            budget:object, reasons:string[], downgrade:boolean}}
 */
function route(envelope, options = {}) {
  const e = envelope || {};
  const capsule = e.capsule || e;
  const classification = classify(capsule);
  let tier = classification.tier;
  const reasons = classification.reasons.slice();
  let downgrade = false;

  // A human override wins over the classifier, but is recorded.
  if (options.tierOverride && TIERS.includes(options.tierOverride)) {
    reasons.push('tier overridden by human to ' + options.tierOverride);
    tier = options.tierOverride;
  }

  let topology = topologyFor(capsule, tier);
  let budget = coordinationBudget(tier, classification.predictedMinutes, {
    seats: topology.seats,
    rounds: topology.rounds,
    perTurnMinutes: options.perTurnMinutes,
    synthesisMinutes: options.synthesisMinutes
  });

  // The 15% rule downgrades rather than fails.
  if (tier === 'L4' && !budget.ok) {
    reasons.push('downgraded L4 -> L3: ' + budget.reason +
      ' (estimate ' + budget.actualEstimate + 'min > budget ' + budget.budgetMinutes + 'min)');
    tier = 'L3';
    downgrade = true;
    topology = topologyFor(capsule, tier);
    budget = coordinationBudget(tier, classification.predictedMinutes, {
      seats: topology.seats,
      rounds: topology.rounds,
      perTurnMinutes: options.perTurnMinutes,
      synthesisMinutes: options.synthesisMinutes
    });
    if (!budget.ok) {
      reasons.push('downgraded L3 -> L2: ' + budget.reason);
      tier = 'L2';
      downgrade = true;
      topology = topologyFor(capsule, tier);
      budget = coordinationBudget(tier, classification.predictedMinutes, {
        seats: topology.seats,
        rounds: topology.rounds,
        perTurnMinutes: options.perTurnMinutes,
        synthesisMinutes: options.synthesisMinutes
      });
    }
  }

  // A roundtable additionally requires explicit human approval.
  if (topology.kind === 'roundtable' && !options.roundtableApproved) {
    reasons.push('roundtable requires explicit human approval; degrading to dual_control');
    tier = 'L3';
    downgrade = true;
    topology = topologyFor(capsule, tier);
    budget = coordinationBudget(tier, classification.predictedMinutes, {
      seats: topology.seats,
      rounds: topology.rounds,
      perTurnMinutes: options.perTurnMinutes,
      synthesisMinutes: options.synthesisMinutes
    });
    if (!budget.ok) {
      reasons.push('downgraded L3 -> L2: ' + budget.reason);
      tier = 'L2';
      downgrade = true;
      topology = topologyFor(capsule, tier);
      budget = coordinationBudget(tier, classification.predictedMinutes, {
        seats: topology.seats,
        rounds: topology.rounds,
        perTurnMinutes: options.perTurnMinutes,
        synthesisMinutes: options.synthesisMinutes
      });
    }
  }

  const carrier = (e.execution && e.execution.carrier) || 'cursor-ide';
  const model = (e.execution && e.execution.model_profile) || { reasoning: 'Low', fast: false };

  return {
    carrier,
    model,
    tier,
    topology,
    budget,
    reasons,
    downgrade,
    predictedMinutes: classification.predictedMinutes
  };
}

/**
 * The conservative default reasoning effort for a tier.
 * L1/L2 stay cheap; L3+ needs the reasoning budget.
 */
function defaultReasoning(tier) {
  if (tier === 'L0' || tier === 'L1') return 'None';
  if (tier === 'L2') return 'Low';
  return 'High';
}

module.exports = {
  TIERS,
  COORDINATION_BUDGET_RATIO,
  DEFAULT_PER_TURN_MINUTES,
  DEFAULT_DUAL_TURN_MINUTES,
  MAX_SEATS,
  MAX_ROUNDS,
  MAX_DUAL_ROUNDS,
  DEFAULT_DUAL_ROUNDS,
  defaultPerTurnMinutes,
  classify,
  topologyFor,
  coordinationBudget,
  route,
  predictMinutes,
  defaultReasoning
};
