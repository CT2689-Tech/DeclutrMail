import { Module } from '@nestjs/common';
import { Queue } from 'bullmq';

import {
  ACTION_RECOVERY_QUEUE,
  LABEL_ACTION_QUEUE,
  UNSUB_EXECUTION_QUEUE,
} from '@declutrmail/workers';
import type {
  ActionRecoveryJobData,
  LabelActionJobData,
  UnsubExecutionJobData,
} from '@declutrmail/workers';

import { AuthModule } from '../auth/auth.module.js';
import { EntitlementsModule } from '../common/entitlements/entitlements.module.js';
import { MailboxAccountsModule } from '../mailboxes/mailbox-accounts.module.js';
import { ActionsController } from './actions.controller.js';
import { UnsubscribeBacklogService } from './unsubscribe-backlog.service.js';
import { ACTION_RECOVERY_QUEUE_TOKEN, ActionRecoveryService } from './action-recovery.service.js';
import { ACTION_QUEUE_TOKEN, ActionsService, UNSUB_QUEUE_TOKEN } from './actions.service.js';
import { apiQueueConnection } from '../common/redis-fail-fast.js';

/**
 * ActionsModule (D226) — producer side of the async destructive-action
 * pipeline. Owns the `action_jobs` write surface + the label-action
 * queue producer.
 *
 * The queue CONSUMER (`LabelActionWorker`) lives in the worker process;
 * this module only enqueues. Queue construction is fail-open (matches
 * TriageModule): when `REDIS_URL` is absent the factory returns `null`,
 * so `GET /api/actions/:id` stays reachable and only the enqueue paths
 * surface a clear error.
 *
 * Exports `ActionsService` so `UndoModule` can enqueue reverse (undo)
 * jobs through the same pipeline.
 */
@Module({
  imports: [AuthModule, EntitlementsModule, MailboxAccountsModule],
  controllers: [ActionsController],
  providers: [
    {
      provide: ACTION_QUEUE_TOKEN,
      useFactory: (): Queue<LabelActionJobData> | null => {
        const url = process.env.REDIS_URL;
        if (!url) {
          return null;
        }
        return new Queue<LabelActionJobData>(LABEL_ACTION_QUEUE, {
          connection: apiQueueConnection(url),
        });
      },
    },
    {
      provide: ACTION_RECOVERY_QUEUE_TOKEN,
      useFactory: (): Queue<ActionRecoveryJobData> | null => {
        const url = process.env.REDIS_URL;
        if (!url) {
          return null;
        }
        return new Queue<ActionRecoveryJobData>(ACTION_RECOVERY_QUEUE, {
          connection: apiQueueConnection(url),
        });
      },
    },
    {
      // Unsub-execution queue producer (D9 Wave 2). Consumer is
      // `UnsubExecutionWorker` in the worker process. Same fail-open
      // contract as the label queue.
      provide: UNSUB_QUEUE_TOKEN,
      useFactory: (): Queue<UnsubExecutionJobData> | null => {
        const url = process.env.REDIS_URL;
        if (!url) {
          return null;
        }
        return new Queue<UnsubExecutionJobData>(UNSUB_EXECUTION_QUEUE, {
          connection: apiQueueConnection(url),
        });
      },
    },
    ActionsService,
    ActionRecoveryService,
    UnsubscribeBacklogService,
  ],
  exports: [ActionsService, UnsubscribeBacklogService],
})
export class ActionsModule {}
