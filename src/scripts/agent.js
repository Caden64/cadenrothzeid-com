import { createAgent, registerTools } from '@ui-sdk/web/agent';
import { registerPortfolioTools } from './portfolio-tools.mjs';

if (!window.portfolioAgent) {
  const agent = createAgent();
  const unregisterUiTools = registerTools(agent, { allow: (step) => !step.confirm });
  const unregisterPortfolioTools = registerPortfolioTools();
  window.portfolioAgent = agent;
  if (import.meta.hot) {
    import.meta.hot.dispose(() => {
      unregisterUiTools();
      unregisterPortfolioTools();
      delete window.portfolioAgent;
    });
  }
}
