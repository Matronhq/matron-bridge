import { deepseekConfigOverrides, deepseekKeyEnv, deepseekModelOptions } from './deepseek-provider.js';
import { abliterationConfigOverrides, abliterationKeyEnv, abliterationModelOptions,
  isAbliterationModel } from './abliteration-provider.js';

// The custom model providers the Codex agent can be pointed at, behind one
// interface: the session adapter, the picker and the spawn env ask here and
// never name a provider themselves.

/**
 * The Codex config overrides that select a custom provider for a model, or {}
 * for a model the default provider serves.
 *
 * @param {unknown} model the selected model id
 * @returns {object} config overrides
 */
export function codexProviderOverrides(model) {
  return { ...deepseekConfigOverrides(model), ...abliterationConfigOverrides(model) };
}

/**
 * The provider id a model's thread is bound to ('default' for Codex's own).
 *
 * @param {unknown} model the selected model id
 * @returns {string} the provider id
 */
export function codexProviderId(model) {
  return codexProviderOverrides(model).model_provider || 'default';
}

/**
 * Whether a model is restricted: it has had its refusals removed, so it is
 * kept away from the sessions where a compliant model can do most harm.
 *
 * @param {unknown} model the selected model id
 * @returns {boolean} true for a restricted model
 */
export function isRestrictedModel(model) {
  return isAbliterationModel(model);
}

/**
 * Why a restricted model may not run here, or null when it may. The
 * Coordinator acts across every session and box, and a turn another person
 * starts carries their words: neither runs on a model with no refusals.
 *
 * @param {unknown} model the model the turn would run on
 * @param {{coordinator?: boolean, guest?: boolean}} where the kind of session or turn
 * @returns {string|null} the reason, or null
 */
export function restrictedModelRefusal(model, { coordinator = false, guest = false } = {}) {
  if (!isRestrictedModel(model)) return null;
  if (coordinator) return `${model} has its refusals removed and cannot run the Coordinator. Pick another model.`;
  if (guest) return `this session's model (${model}) has its refusals removed, and such a model does not take turns another person starts`;
  return null;
}

/**
 * The env every Codex session gets so a configured provider key is readable.
 * A Coordinator never runs a restricted model, so it is not handed that key.
 *
 * @param {Record<string, string|undefined>} baseEnv the environment to read
 * @param {{coordinator?: boolean}} where the kind of session
 * @returns {Record<string, string>} env additions
 */
export function codexProviderKeyEnv(baseEnv = process.env, { coordinator = false } = {}) {
  return { ...deepseekKeyEnv(baseEnv), ...(coordinator ? {} : abliterationKeyEnv(baseEnv)) };
}

/**
 * The extra picker options: each provider's models, only where its key is set,
 * and no restricted model for the Coordinator.
 *
 * @param {Record<string, string|undefined>} baseEnv the environment to read
 * @param {{coordinator?: boolean}} where the kind of session
 * @returns {Array<{value: string, label: string}>} the options
 */
export function codexProviderModelOptions(baseEnv = process.env, { coordinator = false } = {}) {
  return [...deepseekModelOptions(baseEnv), ...(coordinator ? [] : abliterationModelOptions(baseEnv))];
}
