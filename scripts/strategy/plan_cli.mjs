import {plan} from './engine.mjs';
let data='';for await(const chunk of process.stdin)data+=chunk;const {account,signal}=JSON.parse(data);process.stdout.write(JSON.stringify(plan(account,signal)));
