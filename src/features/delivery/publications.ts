import { pool } from '../../db/db';
import { PublicationService } from './publicationService';

export const publications = new PublicationService(pool);
