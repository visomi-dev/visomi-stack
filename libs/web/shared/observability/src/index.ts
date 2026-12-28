export { appVisitPage, siteVisitPage, stackVisitPages, visitPeriods } from './lib/visits';
export type { VisitCount, VisitLocale, VisitPage, VisitPeriod, VisitSummary } from './lib/visits';
export {
  applications,
  browserErrorCodes,
  browserErrorKinds,
  browserPerformanceMetrics,
  browserRouteMetrics,
  screens,
} from './lib/contract';
export type {
  BrowserApplication,
  BrowserErrorCode,
  BrowserErrorKind,
  BrowserErrorReport,
  BrowserLocation,
  BrowserPerformanceMeasurement,
  BrowserPerformanceMetric,
  BrowserPerformanceReport,
  BrowserRouteMetric,
  BrowserScreen,
  BrowserTelemetryConfig,
} from './lib/contract';
export { browserLocation, createBrowserReporter } from './lib/browser';
export {
  browserErrorKind,
  browserScreen,
  describeBrowserError,
  type UnhandledErrorCode,
} from './lib/error-description';
export { browserConsentKey, createBrowserConsent, type BrowserConsent } from './lib/consent';
export { connectConsentNotice, consentConfirmationSeconds, type ConsentNoticeView } from './lib/consent-notice';
export { browserPrivacyCopy } from './lib/privacy-copy';
export { browserActivityApplication, browserFlowFeature, browserUsageFeature, isBrowserActivity } from './lib/activity';
export {
  aggregateTraces,
  limitedSearchStart,
  telemetryFailureCategories,
  traceOperations,
  traceService,
  traceServiceForOperation,
  telemetryWindows,
  telemetryWindowHours,
} from './lib/jaeger-traces';
export type {
  ObservabilitySnapshot,
  TelemetryFailure,
  TelemetryKind,
  TelemetryGroup,
  TelemetrySeries,
  TelemetrySelection,
  TelemetryWindow,
} from './lib/jaeger-traces';
export type {
  BrowserActivity,
  BrowserActivityTiming,
  BrowserFlow,
  BrowserOutcome,
  BrowserUsageEvent,
  PrfOutputs,
  VaultPhase,
  VaultTemperature,
} from './lib/activity';

export { telemetryFeatures, type TelemetryFeature } from './lib/features';
export * from './lib/application-paths';
export * from './lib/return-path';
