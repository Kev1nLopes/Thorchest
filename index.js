import { ThorchestMaster } from './master.js';


    // TCP, UDP, HTTP or cli
    // user can create how much workers as they want, but it is recommended to create as many workers as the number of CPU cores available

const master = new ThorchestMaster();