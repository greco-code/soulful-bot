import { pool } from '../../db/db';
import { OrganisationService } from './organisationService';

export const organisations = new OrganisationService(pool);
