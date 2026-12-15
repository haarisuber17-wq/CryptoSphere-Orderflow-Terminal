import { Router, type IRouter } from "express";
import biasRouter from "./bias";
import healthRouter from "./health";

const router: IRouter = Router();

router.use(healthRouter);
router.use(biasRouter);

export default router;
