import type { MapDefinition } from '../../shared/types';
import openArena from './open_arena.json';
import corridor from './corridor.json';
import warehouse from './warehouse.json';
import splitRoute from './split_route.json';
import crossroads from './crossroads.json';
import pillars from './pillars.json';
import ring from './ring.json';
import bastion from './bastion.json';

export const MAPS: Record<string, MapDefinition> = {
  open_arena: openArena as MapDefinition,
  corridor: corridor as MapDefinition,
  warehouse: warehouse as MapDefinition,
  split_route: splitRoute as MapDefinition,
  crossroads: crossroads as MapDefinition,
  pillars: pillars as MapDefinition,
  ring: ring as MapDefinition,
  bastion: bastion as MapDefinition,
};

export const MAP_IDS = Object.keys(MAPS);

export function getMap(id: string): MapDefinition {
  const m = MAPS[id];
  if (!m) throw new Error(`unknown map: ${id}`);
  return m;
}
