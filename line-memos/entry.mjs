import original from './worker.js';
import {withMemos} from './receive.mjs';
export default withMemos(original);
