import { createRoot } from 'react-dom/client';
import { DoryProvider } from '@getdory/app-ui';
import '@getdory/app-ui/styles.css';
import './studio.css';
import App from './App';

createRoot(document.getElementById('root')!).render(
    <DoryProvider apiVersion={2}>
        <App />
    </DoryProvider>,
);
