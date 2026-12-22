import { writeFileSync } from 'node:fs';

import { renderStackSchema } from './config';

writeFileSync(new URL('../../stack.schema.json', import.meta.url), renderStackSchema());
