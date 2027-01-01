import { expect,it } from 'vitest';
import { MetadataSchema } from '../index.js';

it.each(['__proto__','constructor','prototype'])('rejects the reserved metadata key %s with an understandable message',key=>{
  const result=MetadataSchema.safeParse(JSON.parse(`{"${key}":"value"}`));
  expect(result.success).toBe(false);
  if(!result.success)expect(result.error.issues[0]?.message).toContain('Metadata key');
});
