// @ts-nocheck — a fixture, not engine code: `astro:content` lives in the Astro project.
import { defineCollection, reference, z } from "astro:content";

const blog = defineCollection({
  schema: z.object({
    title: z.string(),
    description: z.string().optional(),
    released: z.coerce.date(),
    author: reference("authors"),
    category: z.enum(["guide", "note"]),
  }),
});

const authors = defineCollection({
  schema: z.object({
    name: z.string(),
    website: z.string().optional(),
  }),
});

export const collections = { blog, authors };
