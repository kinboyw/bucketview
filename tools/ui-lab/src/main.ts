import { createApp } from 'vue';
import { createPinia } from 'pinia';
import App from './App.vue';
import './tokens.css';
import './workbench.css';
import './demo.css';

createApp(App).use(createPinia()).mount('#app');
