import { expect, it } from 'vitest';
import SwaggerParser from '@apidevtools/swagger-parser';
import { openapi } from '../http/openapi.js';

it('validates the generated OpenAPI document independently', async () => {
  const document = openapi();
  await expect(SwaggerParser.validate(JSON.parse(JSON.stringify(document)))).resolves.toBeDefined();
});
