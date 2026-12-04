// @talos/core generates UUIDv7 ids with crypto.getRandomValues, which Hermes doesn't provide.
import { getRandomValues } from 'expo-crypto';

const g = globalThis as any;
if (!g.crypto) g.crypto = {};
if (typeof g.crypto.getRandomValues !== 'function') g.crypto.getRandomValues = getRandomValues;
