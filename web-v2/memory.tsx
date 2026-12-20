import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import { EvolutionWorkbench } from './modules/evolution/EvolutionWorkbench';
import './components/markdown/markdown-content.css';
import './components/ui/field-select.css';
import './modules/project/components/project-chat.css';
import './modules/evolution/evolution-issues.css';
import './memory.css';

document.querySelector('.date time')!.textContent = new Date().toLocaleDateString('zh-CN', {
  month: 'long',
  day: 'numeric',
  weekday: 'short',
});
createRoot(document.getElementById('memory')!).render(
  <BrowserRouter>
    <EvolutionWorkbench />
  </BrowserRouter>,
);
