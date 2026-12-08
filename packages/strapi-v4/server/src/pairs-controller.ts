import { deletePairFiles, listPairs, PairError, remigratePair, revertPair } from './pairs';

const num = (v: unknown): number | undefined => {
  if (v === undefined || v === null || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
};

function handlePairError(ctx: any, err: unknown) {
  if (err instanceof PairError) {
    ctx.status = err.status;
    ctx.body = {
      error: {
        status: err.status,
        name: err.status === 409 ? 'ConflictError' : err.status === 404 ? 'NotFoundError' : 'ValidationError',
        message: err.message,
        ...(err.details ? { details: err.details } : {}),
      },
    };
    return;
  }
  throw err;
}

export const pairsController = ({ strapi }: { strapi: any }) => ({
  async list(ctx: any) {
    const page = Math.max(1, Math.floor(num(ctx.query.page) ?? 1));
    const pageSize = Math.min(200, Math.max(1, Math.floor(num(ctx.query.pageSize) ?? 20)));
    const { data, pagination } = await listPairs(strapi, { page, pageSize });
    ctx.body = { data, pagination };
  },

  async deleteFiles(ctx: any) {
    const body = ctx.request.body;
    if (
      !body ||
      typeof body !== 'object' ||
      !Array.isArray(body.fileIds) ||
      !body.fileIds.length ||
      !body.fileIds.every((id: unknown) => Number.isInteger(id))
    ) {
      return ctx.badRequest('Send `fileIds` as a non-empty array of integers');
    }
    try {
      const data = await deletePairFiles(strapi, body.fileIds);
      ctx.body = { data };
    } catch (err) {
      handlePairError(ctx, err);
    }
  },

  async revert(ctx: any) {
    try {
      const data = await revertPair(strapi, Number(ctx.params.id));
      ctx.body = { data };
    } catch (err) {
      handlePairError(ctx, err);
    }
  },

  async remigrate(ctx: any) {
    try {
      const data = await remigratePair(strapi, Number(ctx.params.id));
      ctx.body = { data };
    } catch (err) {
      handlePairError(ctx, err);
    }
  },
});
