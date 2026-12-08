import { beforeEach } from 'vitest';
import { freshDatabase } from './helpers';

beforeEach(async () => {
    await freshDatabase();
});
