/**
 * Tool catalog entry (specs/mcp-server). Every tool module registers itself
 * on import; the server imports ONLY this index, so a tool file that is not
 * listed here is unreachable in the live server even though its own tests
 * pass. `catalog.test.ts` compares this list against the files on disk.
 */
import './session';
import './retreat';
import './participants';
import './tables';
import './beds';
import './payments';
import './inventory';
import './responsibilities';
import './schedule';
import './tasks';
import './teams';
import './responsibilities-write';
import './schedule-write';
import './tasks-write';
import './teams-write';
import './whatsapp';
