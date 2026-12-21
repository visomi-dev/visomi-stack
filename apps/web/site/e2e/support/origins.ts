import { localWebOrigins } from '@visomi-stack/dev-testing/loopback-origins';
import { resolvePorts } from '@visomi-stack/dev-testing/ports';

export const siteHosts = localWebOrigins(resolvePorts().ports.e2eSite);
