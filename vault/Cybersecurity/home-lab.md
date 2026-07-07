---
title: Home Lab
tags: [cybersecurity, home-lab]
created: 2026-07-05
---

# Home Lab

## Overview & Architecture Goal

The primary goal of this home lab setup is to establish a comprehensive Security Operations Center (SOC) simulation environment. This architecture focuses on implementing layered defense mechanisms, centralized logging, and real-time threat detection/response capabilities. We are simulating an enterprise network segment undergoing continuous monitoring from the perimeter to individual endpoints.

**Core Pillars:**
1. **Centralized Logging & SIEM:** Collecting all security events in one place (ELK + Wazuh).
2. **Network Visibility:** Monitoring traffic flow and identifying anomalies (Snort/IDS).
3. **Endpoint Visibility:** Deep inspection of process execution and file activity (Sysmon, Osquery).

***

## Architecture Diagram Concept

**(Conceptual Placement)**

*   **Perimeter/WAN:** Incoming traffic analyzed by Snort sensors (SPAN mirror required).
*   **Network Core:** Dedicated collector nodes receiving logs from agents.
*   **Monitoring Stack:** ELK cluster serves as the data lake, with Wazuh acting as the advanced correlation and alerting layer on top of it.
*   **Workstations/Clients (Assets):** Run Sysmon and Osquery agents for deep endpoint logging.

***

## Component Setup Notes

### 💾 Logging & SIEM Stack: ELK + Wazuh

**Purpose:** Create a scalable, searchable data platform for Security Information Management (SIEM).
*   **Elasticsearch:** The backend search engine. Must be configured with persistent storage and proper heap sizing. Dedicated cluster nodes are mandatory for production scalability.
*   **Logstash:** The ingestion pipeline. Used to parse, filter, enrich, and normalize logs from various sources (e.g., converting syslog formats, geo-IP lookup).
    *   *Key Pipeline Consideration:* Need dedicated pipelines for network flow data (NetFlow) and endpoint telemetry.
*   **Kibana:** Visualization layer. Used for building dashboards (Threat Heatmaps, Failed Login Attempts over time, Asset Inventory views).
*   **Wazuh:** Acts as the SIEM correlation engine layered atop ELK. It provides agent management, vulnerability detection capabilities, file integrity monitoring (FIM), and crucial alert aggregation that raw syslog logs cannot provide alone.

### 🛡️ Network Intrusion Detection System: Snort

**Purpose:** Monitoring network traffic for signatures of known attacks and anomalies (IDS).
*   **Deployment:** Must be deployed on a segment mirroring the primary ingress/egress points (SPAN port functionality required, or dedicated network tap setup). Running in sniffing mode initially to avoid disrupting traffic flow.
*   **Configuration Checklist:**
    1.  Define ruleset sources (`rules` directory): Use updated community and commercial rule sets.
    2.  Baseline normal traffic: Run Snort silently for a week to minimize false positives based on standard operational protocols (e.g., large internal data transfers).
    3.  Output Handling: Configure Snort logs to be piped directly into Logstash for centralized indexing in Elasticsearch, enabling correlation with endpoint events.

### 💻 Endpoint Visibility Agents: Sysmon & Osquery

**Purpose:** Achieving deep visibility inside the asset—monitoring process creation, file changes, network connections at the host level.

#### A. Sysmon (System Monitor)
*   **Functionality:** Monitors Windows system activity in detail (process hashes, parent/child relationships, network socket creations). Critical for malware analysis and forensic reconstruction.
*   **Deployment Consideration:** Must be deployed using a centralized management tool or agent framework (like Wazuh Agent/Elastic Beats) to ensure configuration consistency and stable log forwarding.
*   **Tuning:** Extremely important step. Over-logging can swamp the system. Only essential events (Process Creation, Network Connect, File Create) should be enabled initially until logs are successfully being ingested and processed by Logstash.

#### B. Osquery
*   **Functionality:** Provides a consistent database-driven view of operating system state on Linux/macOS endpoints (user accounts, running services, installed packages). Excellent for continuous asset inventory auditing.
*   **Integration:** Ideal pairing with Wazuh, allowing the SIEM to query current system state and compare it against defined baselines (e.g., "Is this service supposed to be running?").

***

## Operational Workflow & Use Case Simulation

1.  **Baseline Establishment:** Run all agents/sensors passively for 24 hours to populate the ELK index with "normal" activity data, tuning rule sets and suppressing known false positives.
2.  **Scenario: Malware Detection (Example):**
    *   An unauthorized process starts on Client A -> **Sysmon** logs the Parent PID and Process Hash.
    *   The new connection attempts to an external C2 server -> **Sysmon/Osquery** logs the network attempt.
    *   If the C2 IP is malicious, **Snort** detects the signature and logs a high-severity event.
    *   All three logs are ingested by Logstash -> Indexable in Elasticsearch.
    *   **Wazuh** consumes these indices, correlates the sequence of events (process creation -> network failure) against its rule engine, elevates the severity, and triggers an alert dashboard update in Kibana.

Related: [[Index/index]], [[AI/rag-pipelines]], [[famfi/cybersecurity-outline]]
