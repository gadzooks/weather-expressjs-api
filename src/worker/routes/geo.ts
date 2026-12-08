// Mirrors src/routes/geo.ts (Express)
import { Hono } from 'hono';
import { Env } from '../env';
import { regionHash } from '../regions';
import { RegionHash } from '../../interfaces/geo/Region';

const geo = new Hono<{ Bindings: Env }>();

geo.get('/', (c) => c.json(regionHash));

geo.get('/:regionId', (c) => {
  const regionId = c.req.param('regionId');
  // Same shape as Express: { [regionId]: Region | undefined }
  const result: RegionHash = {};
  // eslint-disable-next-line security/detect-object-injection
  result[regionId] = regionHash[regionId];
  return c.json(result);
});

export default geo;
