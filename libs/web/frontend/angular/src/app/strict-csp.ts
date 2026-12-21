import { z } from 'zod';

// Browser schema validation must avoid dynamically compiling validators.
z.config({ jitless: true });
