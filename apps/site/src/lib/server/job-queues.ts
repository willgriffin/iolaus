// Queue names and limits with no imports, shared by the application and by small
// operator processes that must not load it.

export const AUTO_SUBMIT_APPLICATION_QUEUE = 'auto-submit-applications';
export const OPPORTUNITY_INTELLIGENCE_QUEUE = 'opportunity-intelligence';
export const SCHEDULED_SOURCE_QUEUE = 'agents';
export const SOURCE_CRAWL_QUEUE = 'source-crawls';
export const SOURCE_CRAWL_TIMEOUT_MS = 3 * 60 * 1000;
