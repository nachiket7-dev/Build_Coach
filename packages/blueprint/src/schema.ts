import { z } from 'zod';

/**
 * Build Coach reads the same blueprint JSON that BuildX produces, but it only needs
 * the planning parts: what the app is, its tables, endpoints, screens and stack.
 * Everything else BuildX adds (starter code, diagrams, effort) is allowed and kept,
 * never required, so a real BuildX export imports without edits.
 */
export const HttpMethodSchema = z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);

export const StackSchema = z
  .object({
    framework: z.enum(['next', 'express', 'fastify']).optional(),
    db: z.enum(['postgres', 'supabase', 'mongo']).optional(),
    auth: z.enum(['jwt', 'clerk', 'nextauth']).optional(),
  })
  .optional();

export const SourceBuildxSchema = z
  .object({
    id: z.string().optional(),
    url: z.string().optional(),
    apiUrl: z.string().optional(),
    githubUrl: z.string().optional(),
  })
  .optional();

export const ColumnSchema = z.object({
  name: z.string().min(1),
  type: z.string().default(''),
  note: z.string().optional(),
});

export const TableSchema = z.object({
  table: z.string().min(1),
  columns: z.array(ColumnSchema),
});

export const EndpointSchema = z.object({
  method: HttpMethodSchema,
  path: z.string().startsWith('/', 'must start with a slash, like /orders'),
  description: z.string().default(''),
  auth: z.boolean().optional(),
});

export const ScreenSchema = z.object({
  name: z.string().min(1),
  path: z.string().optional(),
  icon: z.string().optional(),
  components: z.string().optional(),
});

export const FeaturesSchema = z
  .object({
    authentication: z.array(z.string()).default([]),
    core: z.array(z.string()).default([]),
    admin: z.array(z.string()).default([]),
    optional: z.array(z.string()).default([]),
  })
  .default({ authentication: [], core: [], admin: [], optional: [] });

export const BlueprintSchema = z.looseObject({
  appName: z.string().min(1),
  description: z.string().min(1),
  targetUsers: z.string().optional(),
  complexity: z.enum(['Low', 'Medium', 'High']).optional(),
  stack: StackSchema,
  sourceBuildx: SourceBuildxSchema,
  features: FeaturesSchema,
  schema: z.array(TableSchema),
  endpoints: z.array(EndpointSchema),
  screens: z.array(ScreenSchema).default([]),
});

export type HttpMethod = z.infer<typeof HttpMethodSchema>;
export type Stack = NonNullable<z.infer<typeof StackSchema>>;
export type SourceBuildxRef = NonNullable<z.infer<typeof SourceBuildxSchema>>;
export type Blueprint = z.infer<typeof BlueprintSchema>;
export type BlueprintTable = z.infer<typeof TableSchema>;
export type BlueprintEndpoint = z.infer<typeof EndpointSchema>;
export type BlueprintScreen = z.infer<typeof ScreenSchema>;
