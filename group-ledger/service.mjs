import {WorkerEntrypoint} from 'cloudflare:workers';
import {sendExcel,prepareExcel} from './excel-send.mjs';
export {default} from './worker.mjs';

// RPC service binding only. This named entrypoint has no public fetch route,
// arbitrary message input, recipient-ID input, or access to the personal DB.
export class BookLine extends WorkerEntrypoint {
  async prepareExcel(alias,digest){
    return prepareExcel(this.env,alias,digest);
  }
  async sendExcel(alias,day,key){
    return sendExcel(this.env,alias,day,key);
  }
}
