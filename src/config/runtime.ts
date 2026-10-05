import { readConfig } from './config';

// Environment files are loaded explicitly by the launch command, never here.
export const appConfig = readConfig(process.env);
